#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <dlfcn.h>
#import <objc/message.h>
#include <unistd.h>
#include <signal.h>
#include <poll.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <libproc.h>
#import "darwin-recording.h"
#import "darwin-ocr.h"

static volatile sig_atomic_t cuCancelled = 0;
static BOOL cuOwnerPipe = NO;
static int cuInputLockFd = -1;
static _Thread_local NSProgress *__unsafe_unretained cuCommandProgress = nil;
static NSDictionary *cuLeaseKey = nil;
static pid_t cuLeasePid = 0;
static NSRunningApplication *cuLeaseApp = nil;
static NSDictionary *cuPointerLeaseContext = nil;
static NSDictionary *cuPointerLeaseElements = nil;
static NSRunningApplication *cuPointerLeaseApp = nil;
static NSMutableDictionary *cuElementSnapshots = nil;
static NSMutableArray *cuElementSnapshotOrder = nil;
static NSDictionary *cuValidatePointerLease(void);
#ifdef CU_TEST
static NSString *cuTestLockDir = nil;
static NSString *cuTestReleaseFile = nil;
static CGEventFlags cuTestInheritedTextFlags = 0;
static NSNumber *cuTestIdleSeconds = nil;
#endif
static void cuCancel(int signum) { cuCancelled = 1; }
static void cuCheckCancelled(void) {
  if(cuOwnerPipe) { struct pollfd fd={STDIN_FILENO,POLLHUP,0}; if(poll(&fd,1,0)>0 && (fd.revents&POLLHUP)) cuCancelled=1; }
  if(cuCancelled || cuCommandProgress.cancelled) @throw [NSException exceptionWithName:@"cancelled" reason:@"computer request cancelled" userInfo:nil];
}
static void cuLockInput(void) {
  // One physical desktop, including separately launched direct MCP hosts.
  // The kernel releases this lock if the native owner itself crashes.
  NSString *dir=[NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu"];
#ifdef CU_TEST
  if(cuTestLockDir) dir=cuTestLockDir;
  else {
    const char *envLock=getenv("CODEWHALE_CU_TEST_LOCK_DIR");
    if(envLock && envLock[0]) dir=[NSString stringWithUTF8String:envLock];
  }
#endif
  [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:nil];
  int fd=open([[dir stringByAppendingPathComponent:@"input.lock"] fileSystemRepresentation],O_CREAT|O_RDWR|O_NOFOLLOW|O_CLOEXEC,0600);
  if(fd<0) @throw [NSException exceptionWithName:@"input_lock" reason:[NSString stringWithFormat:@"cannot open Computer Use input ownership lock: %s",strerror(errno)] userInfo:nil];
  struct stat st;
  if(fd<0 || fstat(fd,&st)!=0 || !S_ISREG(st.st_mode) || st.st_uid!=getuid() || flock(fd,LOCK_EX|LOCK_NB)!=0) {
    if(fd>=0) close(fd);
    @throw [NSException exceptionWithName:@"input_busy" reason:@"another Computer Use session owns held input; release its key or pointer before sending input" userInfo:nil];
  }
  cuInputLockFd=fd;
}
static BOOL cuFrontmostIsPid(pid_t pid);
static pid_t cuAgentFrontPid(void);
static BOOL cuScreenLocked(void);
static NSNumber *cuWindowOnCurrentSpace(uint32_t wid);
static BOOL cuIsSharingIndicatorWindow(NSDictionary *w);
static BOOL cuHasSharingIndicatorShape(NSDictionary *w);
static NSDictionary *cuWindowDictByID(uint32_t wid);
static BOOL cuIsAXWindowSharingIndicator(AXUIElementRef win, CGRect f, uint32_t wid);
static BOOL cuIsContainerDisplayID(CGDirectDisplayID did);
static BOOL cuIsRetiredContainerDisplayID(CGDirectDisplayID did);
static BOOL cuContainerContainsPoint(CGPoint p);
static BOOL cuContainerWindowParkedInfo(uint32_t wid, CGDirectDisplayID *outDisp);
static BOOL cuIsWindowParkedForPid(uint32_t wid, pid_t pid);
static uint32_t cuFirstParkedWindowForPid(pid_t pid);
static uint32_t cuWindowIdForAX(id w, pid_t pid);
static NSArray *cuOrderedAXWindows(NSArray *rawWindows, pid_t pid);
static NSInteger cuResolveWindowIndex(NSArray *axWindows, pid_t pid, id windowIdArg);
static id cuSelectPrimaryAXWindow(AXUIElementRef appEl, NSArray *wins, pid_t pid, uint32_t preferredWid, NSInteger *outIndex, uint32_t *outWid, CGRect *outFrame);
static BOOL cuWriteImage(CGImageRef image, NSString *file, BOOL png);
static void cuContainerPruneDead(void);
static dispatch_queue_t cuCommandQ;
static void cuInspectImage(CGImageRef image, uint32_t wid, size_t maxDim, BOOL *outBlank, uint64_t *outHash);
static CGImageRef cuCreateScaledImage(CGImageRef image, size_t maxDim);
static BOOL cuRectsMatchTolerance(CGRect a, CGRect b, CGFloat tol) {
  return fabs(a.origin.x - b.origin.x) <= tol && fabs(a.origin.y - b.origin.y) <= tol
    && fabs(a.size.width - b.size.width) <= tol && fabs(a.size.height - b.size.height) <= tol;
}
static BOOL cuIsOwnHelper(NSRunningApplication *a) {
  if(a.processIdentifier == getpid()) return YES;
  NSString *bid = a.bundleIdentifier;
  BOOL knownBundle = [bid isEqual:@"net.codewhale.computer-use"] || [bid isEqual:@"net.codewhale.desktop"] || [bid isEqual:@"net.codewhale.desktop.qa"];
  return knownBundle && [a.executableURL.lastPathComponent isEqual:@"accessibility"];
}
static void cuRequireForeground(NSRunningApplication *expected) {
  NSRunningApplication *actual=NSWorkspace.sharedWorkspace.frontmostApplication;
  if(!cuFrontmostIsPid(expected.processIdentifier))
    @throw [NSException exceptionWithName:@"focus" reason:[NSString stringWithFormat:@"foreground changed to %@ (pid %d); expected %@ (pid %d). No key-down or text was sent to the new foreground application.",actual.localizedName?:@"unknown application",actual.processIdentifier,expected.localizedName?:@"bound application",expected.processIdentifier] userInfo:nil];
}
typedef CFTypeRef (*cuLayoutSourceFn)(void);
typedef CFArrayRef (*cuSourceListFn)(CFDictionaryRef, Boolean);
typedef void *(*cuSourcePropertyFn)(CFTypeRef, CFStringRef);
typedef UInt8 (*cuKeyboardTypeFn)(void);
static NSData *cuLayoutData(NSString *layoutId, UInt32 *keyboardType) {
  __block NSData *data=nil; __block UInt32 type=0;
  void (^read)(void)=^{
    void *hi=dlopen("/System/Library/Frameworks/Carbon.framework/Carbon",RTLD_LAZY);
    if(!hi) return;
    cuLayoutSourceFn current=(cuLayoutSourceFn)dlsym(hi,"TISCopyCurrentKeyboardLayoutInputSource");
    cuSourceListFn list=(cuSourceListFn)dlsym(hi,"TISCreateInputSourceList");
    cuSourcePropertyFn property=(cuSourcePropertyFn)dlsym(hi,"TISGetInputSourceProperty");
    cuKeyboardTypeFn kind=(cuKeyboardTypeFn)dlsym(hi,"LMGetKbdType");
    CFStringRef *dataKey=(CFStringRef *)dlsym(hi,"kTISPropertyUnicodeKeyLayoutData"), *idKey=(CFStringRef *)dlsym(hi,"kTISPropertyInputSourceID");
    if(!current || !list || !property || !dataKey || !idKey) return;
    CFTypeRef source=NULL;
    if(layoutId) {
      CFArrayRef found=list((__bridge CFDictionaryRef)@{(__bridge NSString *)*idKey:layoutId},true);
      if(found && CFArrayGetCount(found)>0) source=CFRetain(CFArrayGetValueAtIndex(found,0));
      if(found) CFRelease(found);
    } else source=current();
    if(!source) return;
    CFDataRef layout=property(source,*dataKey);
    if(layout) data=[(__bridge NSData *)layout copy];
    if(kind) type=kind();
    CFRelease(source);
  };
  if(NSThread.isMainThread) read(); else dispatch_sync(dispatch_get_main_queue(),read);
  if(keyboardType) *keyboardType=type;
  return data;
}
static NSDictionary *cuKeyForCharacter(NSDictionary *args) {
  NSString *wanted=args[@"char"];
  if(![wanted isKindOfClass:NSString.class] || wanted.length!=1) return args;
  UInt32 type=0;
  NSData *data=cuLayoutData([args[@"layout_id"] isKindOfClass:NSString.class]?args[@"layout_id"]:nil,&type);
  if(!data.length) return args;
  CGEventFlags flags=[args[@"flags"] unsignedLongLongValue];
  if([args[@"char_shift"] boolValue]) flags&=~(CGEventFlags)kCGEventFlagMaskShift;
  BOOL command=(flags&kCGEventFlagMaskCommand)!=0, chord=(flags&(kCGEventFlagMaskCommand|kCGEventFlagMaskControl|kCGEventFlagMaskAlternate))!=0;
  const UInt32 added[4]={0,2,8,10};
  const CGEventFlags addedFlags[4]={0,kCGEventFlagMaskShift,kCGEventFlagMaskAlternate,kCGEventFlagMaskShift|kCGEventFlagMaskAlternate};
  for(int pass=command?0:1;pass<2;pass++) for(int step=0;step<(chord?2:4);step++) {
    for(UInt16 key=0;key<128;key++) {
      if(key==65 || key==67 || key==69 || (key>=71 && key<=92)) continue;
      UInt32 dead=0; UniChar out[8]; UniCharCount length=0;
      OSStatus status=UCKeyTranslate((const UCKeyboardLayout *)data.bytes,key,kUCKeyActionDown,added[step]|(pass==0?1:0),type,kUCKeyTranslateNoDeadKeysMask,&dead,8,&length,out);
      if(status!=noErr || length!=1 || out[0]!=[wanted characterAtIndex:0]) continue;
      NSMutableDictionary *resolved=[args mutableCopy];
      resolved[@"code"]=@(key); resolved[@"flags"]=@(flags|addedFlags[step]);
      return resolved;
    }
  }
  return args;
}
static CGKeyCode cuLayoutKey(NSString *character, CGKeyCode fallback, CGEventFlags flags) {
  return [cuKeyForCharacter(@{@"char":character,@"code":@(fallback),@"flags":@(flags)})[@"code"] unsignedShortValue];
}
static id cuPostKey(NSDictionary *args, pid_t destination) {
  CGEventRef event=CGEventCreateKeyboardEvent(NULL,[args[@"code"] unsignedShortValue],[args[@"down"] boolValue]);
  CGEventSetFlags(event,[args[@"flags"] unsignedLongLongValue]);
  if([args[@"foreground_input"] boolValue]) CGEventPost(kCGHIDEventTap,event);
  else CGEventPostToPid(destination,event);
  CFRelease(event);
  return @{@"action_sent":@YES,@"code":@([args[@"code"] unsignedShortValue])};
}
static id cuJSONSafe(id value) {
  if([value isKindOfClass:NSNumber.class]) return isfinite([value doubleValue]) ? value : NSNull.null;
  if([value isKindOfClass:NSDictionary.class]) {
    NSMutableDictionary *out=[NSMutableDictionary dictionaryWithCapacity:[value count]];
    for(id key in value) if([key isKindOfClass:NSString.class]) out[key]=cuJSONSafe(value[key]);
    return out;
  }
  if([value isKindOfClass:NSArray.class]) {
    NSMutableArray *out=[NSMutableArray arrayWithCapacity:[value count]];
    for(id item in value) [out addObject:cuJSONSafe(item)];
    return out;
  }
  if([value isKindOfClass:NSString.class]) {
    if([value dataUsingEncoding:NSUTF8StringEncoding]) return value;
    NSMutableString *text=[value mutableCopy];
    for(NSUInteger i=0;i<text.length;i++) {
      unichar c=[text characterAtIndex:i];
      if(CFStringIsSurrogateHighCharacter(c) && i+1<text.length && CFStringIsSurrogateLowCharacter([text characterAtIndex:i+1])) i++;
      else if(CFStringIsSurrogateHighCharacter(c) || CFStringIsSurrogateLowCharacter(c)) [text replaceCharactersInRange:NSMakeRange(i,1) withString:@"\uFFFD"];
    }
    return text;
  }
  return NSNull.null;
}
static NSData *cuJSON(id value, NSError **error) {
  if(([value isKindOfClass:NSDictionary.class] || [value isKindOfClass:NSArray.class]) && ![NSJSONSerialization isValidJSONObject:value]) value=cuJSONSafe(value);
  NSData *data=[NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingFragmentsAllowed error:error];
  return data ?: [NSJSONSerialization dataWithJSONObject:cuJSONSafe(value) options:NSJSONWritingFragmentsAllowed error:error];
}
static void cuPrint(id result) {
  NSData *data=cuJSON(result,nil);
  puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String); fflush(stdout);
}
static void cuReleaseLease(void) {
#ifdef CU_TEST
  if(cuTestReleaseFile) { [@"released" writeToFile:cuTestReleaseFile atomically:YES encoding:NSUTF8StringEncoding error:nil]; cuTestReleaseFile=nil; }
#endif
  if(cuLeaseKey) {
    NSMutableDictionary *up=[cuLeaseKey mutableCopy]; up[@"down"]=@NO;
    if([up[@"foreground_input"] boolValue] || !cuLeaseApp.terminated) cuPostKey(up,cuLeasePid);
    cuLeaseKey=nil; cuLeaseApp=nil;
  }
  cuPointerLeaseContext=nil; cuPointerLeaseElements=nil; cuPointerLeaseApp=nil;
  if(cuInputLockFd>=0) { close(cuInputLockFd); cuInputLockFd=-1; }
}
static void cuWaitForLease(void) {
  NSMutableData *buffer=[NSMutableData data];
  @try {
    while(!cuCancelled) {
      struct pollfd fd={STDIN_FILENO,POLLIN|POLLHUP,0};
      int ready=poll(&fd,1,100);
      if(ready<=0) continue;
      uint8_t bytes[4096]; ssize_t n=read(STDIN_FILENO,bytes,sizeof(bytes));
      if(n<=0) break;
      [buffer appendBytes:bytes length:(NSUInteger)n];
      if(buffer.length>65536) break;
      while(YES) {
        NSRange newline=[buffer rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0,buffer.length)];
        if(newline.location==NSNotFound) break;
        NSData *line=[buffer subdataWithRange:NSMakeRange(0,newline.location)];
        [buffer replaceBytesInRange:NSMakeRange(0,newline.location+1) withBytes:NULL length:0];
        id request=[NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
        if(![request isKindOfClass:NSDictionary.class] || [request[@"release"] boolValue] || ![request[@"validate"] boolValue] || !cuPointerLeaseContext) return;
        @try { cuPrint(cuValidatePointerLease()); }
        @catch(NSException *error) { cuPrint(@{@"validated":@NO,@"error":error.reason?:error.name}); return; }
      }
    }
  } @finally { cuReleaseLease(); }
}

/**
 * Window-routed events go to the target's process and never borrow the
 * front process. The host sends foreground_input or, in standard approval
 * mode, focus_lease; strict mode sends neither and keeps refusing them.
 */
static void cuRequireLease(NSDictionary *args) {
  if(![args[@"foreground_input"] boolValue] && ![args[@"focus_lease"] boolValue])
    @throw [NSException exceptionWithName:@"background_focus_required" reason:@"background_focus_required: this action needs a brief focus lease, which strict approval mode does not allow; no input was sent. Use accessibility, browser control, or a separate computer." userInfo:nil];
}
static void cuRequireFocusControl(NSDictionary *args) {
  if(![args[@"foreground_input"] boolValue])
    @throw [NSException exceptionWithName:@"background_focus_required" reason:@"background_focus_required: this action requires keyboard focus; no input was sent. Use accessibility, browser control, or a separate computer." userInfo:nil];
}
typedef OSStatus (*cuGetFrontFn)(ProcessSerialNumber *);
typedef OSStatus (*cuGetPSNFn)(pid_t, ProcessSerialNumber *);
typedef OSStatus (*cuSetFrontFn)(ProcessSerialNumber *, uint32_t, uint32_t);
typedef OSStatus (*cuPostRecordFn)(ProcessSerialNumber *, const void *);
typedef void (*cuSetWinLocFn)(CGEventRef, CGPoint);
typedef void (*cuSlPostFn)(pid_t, CGEventRef);
typedef void (*cuSlSetAuthFn)(CGEventRef, id);
static BOOL axActivate(pid_t pid);
static BOOL cuBgResolved = NO;
static cuGetFrontFn cuGetFront;
static cuGetPSNFn cuGetPSN;
static cuSetFrontFn cuSetFront;
static cuPostRecordFn cuPostRecord;
static cuSetWinLocFn cuSetWinLoc;
static cuSlPostFn cuSlPost;
static cuSlSetAuthFn cuSlSetAuth;
static BOOL cuResolveBgPointer(void) {
  if(cuBgResolved) return cuGetFront && cuGetPSN && cuSetFront && cuPostRecord && cuSetWinLoc && cuSlPost;
  cuBgResolved = YES;
  void *sl = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY);
  void *hs = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", RTLD_LAZY);
  if(sl) {
    cuGetFront = (cuGetFrontFn)dlsym(sl, "_SLPSGetFrontProcess");
    cuSetFront = (cuSetFrontFn)dlsym(sl, "SLPSSetFrontProcessWithOptions");
    cuPostRecord = (cuPostRecordFn)dlsym(sl, "SLPSPostEventRecordTo");
    cuSetWinLoc = (cuSetWinLocFn)dlsym(sl, "CGEventSetWindowLocation");
    cuSlPost = (cuSlPostFn)dlsym(sl, "SLEventPostToPid");
    cuSlSetAuth = (cuSlSetAuthFn)dlsym(sl, "SLEventSetAuthenticationMessage");
  }
  if(hs) cuGetPSN = (cuGetPSNFn)dlsym(hs, "GetProcessForPID");
  return cuGetFront && cuGetPSN && cuSetFront && cuPostRecord && cuSetWinLoc && cuSlPost;
}
/**
 * Background input goes to the target process and never through the front
 * process, so the person's keyboard keeps going to their own app (pattern from
 * trycua/cua, MIT). SLEventPostToPid ticks the activity monitor, which
 * Chromium requires; keyboard events also carry an authentication message
 * (macOS 15+) for the same reason, except command chords: NSMenu key
 * equivalents fire only without it.
 */
static void cuPidPost(pid_t pid, CGEventRef e, BOOL authenticate) {
  if(authenticate && cuSlSetAuth) {
    Class cls = NSClassFromString(@"SLSEventAuthenticationMessage");
    SEL sel = NSSelectorFromString(@"messageWithEventRecord:pid:version:");
    void *record = *(void **)((char *)e + 0x18);
    if(cls && record && [cls respondsToSelector:sel]) {
      id message = ((id (*)(Class, SEL, void *, int, uint32_t))objc_msgSend)(cls, sel, record, pid, 0);
      if(message) cuSlSetAuth(e, message);
    }
  }
  cuSlPost(pid, e);
}
/**
 * A 248-byte window record to a process. Kind 0x0d with direction 1 makes the
 * window the app's focused window without activating or raising the app
 * (focus-without-raise, from yabai via trycua/cua, both MIT); kinds 0x01 and
 * 0x02 are the make-key pair. The person's app is never sent a defocus record:
 * that left its key window deaf to typing until it was clicked again.
 */
static void cuPostWindowRecord(ProcessSerialNumber *psn, uint32_t wid, uint8_t kind) {
  uint8_t rec[0xf8] = {0};
  rec[0x04] = 0xf8; rec[0x08] = kind;
  memcpy(rec + 0x3c, &wid, sizeof wid);
  if(kind == 0x0d) rec[0x8a] = 0x01;
  else { rec[0x3a] = 0x10; memset(rec + 0x20, 0xff, 0x10); }
  cuPostRecord(psn, rec);
}
/** Frontmost visible layer-0 window of pid containing p. */
static BOOL cuWindowAtPointForPid(pid_t pid, CGPoint p, uint32_t *outWin, CGRect *outFrame) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
  for(NSDictionary *w in windows) {
    if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid || [w[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
    if(cuIsSharingIndicatorWindow(w)) continue;
    NSNumber *alpha = w[(__bridge NSString *)kCGWindowAlpha];
    if(alpha && alpha.doubleValue <= 0) continue;
    CGRect frame;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], &frame) || !CGRectContainsPoint(frame,p)) continue;
    *outWin = [w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    *outFrame = frame;
    return YES;
  }
  return NO;
}
/**
 * State for a window-routed background action. Measured on macOS 26.1 with an
 * AppKit fixture: keys, chords, typing, pixel clicks, drags and scroll reach a
 * background app posted to its process after a focus record to its window
 * alone, and the person's app keeps both front and key focus throughout. The
 * front process is never borrowed. A pointer gesture leads with an off-screen
 * primer press so first-mouse handling consumes it instead of the real press.
 * A menu opened in a background app does take key focus, so it is held across
 * calls only briefly (watchdog-capped) and closed with Escape. Chromium
 * rebuilds its AX tree lazily, so observes poll through the rebuild.
 */
typedef struct { ProcessSerialNumber targetPSN, postPSN; pid_t targetPid; pid_t postPid; uint32_t postWin; int64_t gesture; CGPoint origin; } cuBgLease;
static BOOL axActivate(pid_t pid);
static BOOL cuFrontmostIsPid(pid_t pid);
static id attr(AXUIElementRef el, NSString *name);
static void axPrepare(AXUIElementRef app);
/**
 * The frame and owner pid of a CGWindow by number — no pid filter, because
 * the window an action is routed to may belong to a hosting service.
 */
static BOOL cuWindowRecord(uint32_t winNum, CGRect *outFrame, pid_t *outPid, BOOL visibleOnly) {
  if(!winNum) return NO;
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, winNum));
  for(NSDictionary *w in windows) {
    if([w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue] != winNum) continue;
    if(visibleOnly && (![w[(__bridge NSString *)kCGWindowIsOnscreen] boolValue] || [w[(__bridge NSString *)kCGWindowLayer] intValue]!=0)) return NO;
    if(outPid) *outPid = [w[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if(outFrame) CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], outFrame);
    return YES;
  }
  return NO;
}
static BOOL cuWindowInfoForNumber(uint32_t winNum, CGRect *outFrame, pid_t *outPid) {
  return cuWindowRecord(winNum,outFrame,outPid,NO);
}
/**
 * Service-hosted UI (openAndSavePanelService panels and similar XPC surfaces)
 * presents as TWO co-located windows at the same frame: a proxy owned by the
 * client app and the real window owned by the service. Records addressed to
 * the client die in its event queue — the key-equivalent and text handlers
 * run in the service's AppKit. A foreign window only takes over routing when
 * its owner is an XPC service: two ordinary apps can share a frame (two
 * maximized windows), and that must never redirect the user's input.
 */
static BOOL cuHostedWindowAtSameFrame(pid_t excludePid, CGRect f, uint32_t *outWin, pid_t *outPid) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID));
  for(NSDictionary *w in windows) {
    pid_t owner = [w[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if(owner == excludePid || [w[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
    CGRect b;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], &b)) continue;
    if(fabs(b.origin.x - f.origin.x) > 2 || fabs(b.origin.y - f.origin.y) > 2) continue;
    if(fabs(b.size.width - f.size.width) > 2 || fabs(b.size.height - f.size.height) > 2) continue;
    NSRunningApplication *ra = [NSRunningApplication runningApplicationWithProcessIdentifier:owner];
    if(![ra.bundleIdentifier containsString:@".xpc."]) continue;
    *outWin = [w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
    if(outPid) *outPid = owner;
    return YES;
  }
  return NO;
}
// User-activity yield: before a moment that touches shared input — a front
// lease, a real-pointer gesture, foreground keys — wait for a gap in the
// person's hardware input rather than cutting between their keystrokes.
// kCGAnyInputEventType only counts hardware events (verified 2026-09-17:
// our posted events never tick it), so it is exactly "is the human using
// the machine right now". yield_gap_ms is the quiet window we wait for (0
// disables); yield_wait_ms bounds the wait. A busy desktop refuses before
// input is sent; a deadline is not permission to interrupt the person.
// Returns milliseconds yielded, 0 when the surface was already free.
static double cuYieldToUser(NSDictionary *args) {
  double gap=[args[@"yield_gap_ms"] doubleValue], wait=[args[@"yield_wait_ms"] doubleValue];
  if(gap<=0 || wait<=0) return 0;
  NSTimeInterval start=NSProcessInfo.processInfo.systemUptime;
  while(YES) {
    cuCheckCancelled();
    double idle=CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState,kCGAnyInputEventType);
#ifdef CU_TEST
    if(cuTestIdleSeconds) idle=cuTestIdleSeconds.doubleValue;
#endif
    double elapsed=(NSProcessInfo.processInfo.systemUptime-start)*1000.0;
    if(isfinite(idle) && idle>=0 && idle*1000.0>=gap) return elapsed;
    if(elapsed>=wait)
      @throw [NSException exceptionWithName:@"user_busy" reason:@"user_busy: no quiet input window became available; no input was sent. Wait for the user to finish before trying again." userInfo:nil];
    usleep((useconds_t)(fmin(40.0,wait-elapsed)*1000.0));
  }
}
static BOOL cuAppKeyWindowIs(pid_t pid, uint32_t wid);
static BOOL cuBgLeaseBegin(NSRunningApplication *inputApp, uint32_t winNum, BOOL makeKey, NSDictionary *args, cuBgLease *lease, NSString **why) {
  cuRequireLease(args);
  lease->targetPid = inputApp.processIdentifier;
  lease->gesture = (int64_t)(CFAbsoluteTimeGetCurrent() * 1e6) & 0x7fffffff;
  if(cuGetPSN(lease->targetPid, &lease->targetPSN) != 0) {
    *why = @"could not resolve the process serial number for a window-routed action; no input was sent";
    return NO;
  }
  cuCheckCancelled();
  // Records are addressed to the window's real owner, which is not always
  // the bound app: a service-hosted panel (openAndSavePanelService) leaves
  // a same-frame proxy in the client while its handlers run in the service.
  // Events posted to the client die in its queue, so the focus record and
  // the events go to the owning process.
  lease->postPid = lease->targetPid;
  lease->postPSN = lease->targetPSN;
  lease->postWin = winNum;
  lease->origin = CGPointZero;
  {
    CGRect wf = CGRectZero;
    pid_t owner = 0;
    if(cuWindowInfoForNumber(winNum, &wf, &owner)) {
      lease->origin = wf.origin;
      pid_t real = 0; uint32_t realWin = 0;
      if(owner != lease->targetPid) {
        NSRunningApplication *ra = [NSRunningApplication runningApplicationWithProcessIdentifier:owner];
        if([ra.bundleIdentifier containsString:@".xpc."]) { real = owner; realWin = winNum; }
      } else cuHostedWindowAtSameFrame(lease->targetPid, wf, &realWin, &real);
      if(real && cuGetPSN(real, &lease->postPSN) == 0) { lease->postPid = real; lease->postWin = realWin; }
      else { lease->postPSN = lease->targetPSN; }
    }
  }
  cuPostWindowRecord(&lease->postPSN, lease->postWin, 0x0d);
  usleep(8000);
  if(makeKey) {
    cuPostWindowRecord(&lease->postPSN, lease->postWin, 0x01);
    cuPostWindowRecord(&lease->postPSN, lease->postWin, 0x02);
    if(lease->postPid != lease->targetPid) {
      usleep(30000);
    } else {
      BOOL keyOk = NO;
      for(int waited = 0; waited < 120; waited += 10) {
        usleep(10000);
        cuCheckCancelled();
        if(cuAppKeyWindowIs(lease->targetPid, lease->postWin)) { keyOk = YES; break; }
      }
      if(!keyOk) {
        cuPostWindowRecord(&lease->postPSN, lease->postWin, 0x01);
        cuPostWindowRecord(&lease->postPSN, lease->postWin, 0x02);
        for(int waited = 0; waited < 200; ) {
          int step = MIN(15, 200 - waited);
          usleep((useconds_t)(step * 1000));
          cuCheckCancelled();
          waited += step;
          if(cuAppKeyWindowIs(lease->targetPid, lease->postWin)) { keyOk = YES; break; }
        }
        if(!keyOk) {
          *why = @"key_window_unconfirmed: the exact target window could not be confirmed as the app's key window; no text or key was sent";
          return NO;
        }
      }
    }
  }
  return YES;
}
static BOOL cuFrontmostIsPid(pid_t pid) {
  ProcessSerialNumber front, want;
  if(cuResolveBgPointer() && cuGetFront(&front) == 0 && cuGetPSN(pid, &want) == 0)
    return front.highLongOfPSN == want.highLongOfPSN && front.lowLongOfPSN == want.lowLongOfPSN;
  [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
  return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid;
}
/**
 * A menu opened in a background app takes key focus from the person's app
 * (measured), so it is held across calls only so the next pick can reach it:
 * the state file names it, the next raw-input call or a 6 s watchdog closes
 * it with Escape posted to that process, and nothing is done if it already
 * closed.
 */
static NSString *cuFrontLeaseFile(void) {
  return [NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu/front-lease.json"];
}
static BOOL cuMenuOpenForApp(pid_t pid);
static __thread BOOL cuMenuSearchCut=NO;
static void cuFrontLeaseRestoreIfHeld(void) {
  NSString *file = cuFrontLeaseFile();
  NSData *data = [NSData dataWithContentsOfFile:file];
  if(!data) return;
  NSDictionary *held = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  [NSFileManager.defaultManager removeItemAtPath:file error:nil];
  if(![held isKindOfClass:NSDictionary.class] || !cuResolveBgPointer()) return;
  pid_t targetPid = [held[@"targetPid"] intValue];
  if(targetPid <= 0 || !cuMenuOpenForApp(targetPid)) return;
  for(int down = 1; down >= 0; down--) {
    CGEventRef escape = CGEventCreateKeyboardEvent(NULL, 53, down);
    CGEventSetFlags(escape, 0);
    cuPidPost(targetPid, escape, NO);
    CFRelease(escape);
    usleep(20000);
  }
}
static BOOL cuFrontLeaseHeldForPid(pid_t pid) {
  NSData *data = [NSData dataWithContentsOfFile:cuFrontLeaseFile()];
  if(!data) return NO;
  NSDictionary *held = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return [held isKindOfClass:NSDictionary.class] && [held[@"targetPid"] intValue] == pid;
}
static BOOL cuMenuOpenForAppDepth(pid_t pid, BOOL deep) {
  cuMenuSearchCut = NO;
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
  for(NSDictionary *w in windows)
    if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue] == pid && [w[(__bridge NSString *)kCGWindowLayer] intValue] == kCGPopUpMenuWindowLevel) return YES;
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, deep ? 1.0 : 0.25);
  axPrepare(app);
  NSArray *directChildren = attr(app, @"AXChildren") ?: @[];
  if(!deep) {
    BOOL open = NO;
    for(id node in directChildren) {
      if([attr((__bridge AXUIElementRef)node, @"AXRole") isEqual:@"AXMenu"]) { open = YES; break; }
    }
    CFRelease(app);
    return open;
  }
  int budget = 400;
  double until = NSProcessInfo.processInfo.systemUptime + 0.2;
  NSMutableArray *stack = [NSMutableArray arrayWithArray:directChildren];
  [stack addObjectsFromArray:attr(app, @"AXWindows") ?: @[]];
  BOOL open = NO;
  while(stack.count && budget-- > 0 && !open && NSProcessInfo.processInfo.systemUptime < until) {
    id node = stack.lastObject;
    [stack removeLastObject];
    NSString *role = attr((__bridge AXUIElementRef)node, @"AXRole");
    if([role isEqual:@"AXMenu"]) { open = YES; break; }
    if([role isEqual:@"AXMenuBar"] || [role isEqual:@"AXMenuBarItem"]) continue;
    [stack addObjectsFromArray:attr((__bridge AXUIElementRef)node, @"AXChildren") ?: @[]];
  }
  cuMenuSearchCut = !open && stack.count && budget > 0;
  CFRelease(app);
  return open;
}
static BOOL cuMenuOpenForApp(pid_t pid) {
  return cuMenuOpenForAppDepth(pid, YES);
}
static void cuHoldMenuForPid(pid_t pid);
static void cuFrontLeaseHold(cuBgLease *lease) { cuHoldMenuForPid(lease->targetPid); }
static void cuHoldMenuForPid(pid_t pid) {
  NSString *token = NSUUID.UUID.UUIDString;
  // Menu items take seconds to reappear in Chromium's rebuilt tree; the
  // observe+pick must fit inside the hold.
  NSNumber *deadline = @((long long)([NSDate new].timeIntervalSince1970 * 1000) + 6000);
  NSDictionary *state = @{ @"token": token, @"targetPid": @(pid), @"deadline": deadline };
  NSString *file = cuFrontLeaseFile();
  [NSFileManager.defaultManager createDirectoryAtPath:file.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:@{ NSFilePosixPermissions: @0700 } error:nil];
  NSData *data = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
  if(!data || ![data writeToFile:file atomically:YES]) { cuFrontLeaseRestoreIfHeld(); return; }
  NSDictionary *req = @{ @"tool": @"front_lease_watchdog", @"args": @{ @"token": token, @"deadline": deadline } };
  NSData *reqData = [NSJSONSerialization dataWithJSONObject:req options:0 error:nil];
  if(reqData) {
    NSTask *watch = [NSTask new];
    watch.executableURL = [NSURL fileURLWithPath:NSProcessInfo.processInfo.arguments[0]];
    watch.arguments = @[ [[NSString alloc] initWithData:reqData encoding:NSUTF8StringEncoding] ];
    watch.standardInput = NSFileHandle.fileHandleWithNullDevice;
    watch.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    watch.standardError = NSFileHandle.fileHandleWithNullDevice;
    [watch launchAndReturnError:nil];
  }
}
/**
 * Window routing fields plus a process post, shared by mouse, wheel and
 * keyboard events: the target pid (field 40, Chromium's synthetic-event
 * filter), the window (51, 91, 92), one gesture id (58) and the phase (0:
 * move 2, primer press 1/2, gesture 3).
 */
static CGPoint cuWindowPoint(const cuBgLease *lease, CGPoint at) {
  return CGPointMake(at.x - lease->origin.x, at.y - lease->origin.y);
}
static void cuPostEventRecord(cuBgLease *lease, CGEventRef e, int64_t phase) {
  CGEventType type = CGEventGetType(e);
  BOOL keyboard = type == kCGEventKeyDown || type == kCGEventKeyUp || type == kCGEventFlagsChanged;
  if(!keyboard) {
    CGEventSetIntegerValueField(e, 0, phase);
    CGEventSetIntegerValueField(e, 7, 3);
    CGEventSetIntegerValueField(e, 0x3a, lease->gesture);
  }
  CGEventSetIntegerValueField(e, 0x28, lease->postPid);
  CGEventSetIntegerValueField(e, 0x33, lease->postWin);
  CGEventSetIntegerValueField(e, 0x5b, lease->postWin);
  CGEventSetIntegerValueField(e, 0x5c, lease->postWin);
  cuSetWinLoc(e, cuWindowPoint(lease, CGEventGetLocation(e)));
  cuPidPost(lease->postPid, e, keyboard && !(CGEventGetFlags(e) & kCGEventFlagMaskCommand));
}
/** Move to the gesture's start, then press and release just outside the window's corner. */
static void cuPostPointerPrimer(cuBgLease *lease, CGPoint at) {
  CGEventRef move = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, at, kCGMouseButtonLeft);
  cuPostEventRecord(lease, move, 2);
  CFRelease(move);
  usleep(12000);
  for(int down = 1; down >= 0; down--) {
    CGEventRef e = CGEventCreateMouseEvent(NULL, down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp, CGPointMake(lease->origin.x - 1, lease->origin.y - 1), kCGMouseButtonLeft);
    CGEventSetIntegerValueField(e, kCGMouseEventClickState, 1);
    cuPostEventRecord(lease, e, down ? 1 : 2);
    CFRelease(e);
    usleep(down ? 10000 : 30000);
  }
}
static id attr(AXUIElementRef el, NSString *name);
static void axPrepare(AXUIElementRef app);
/** The CGWindowNumber and frame of the layer-0 window of pid whose frame matches an AX window rect. */
static BOOL cuWindowNumberForFrame(pid_t pid, CGRect axFrame, uint32_t *outWin) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID));
  uint32_t matched = 0;
  for(NSDictionary *w in windows) {
    if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid) continue;
    if([w[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
    if(cuIsSharingIndicatorWindow(w)) continue;
    CGRect b;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], &b)) continue;
    if(fabs(b.origin.x - axFrame.origin.x) > 2 || fabs(b.origin.y - axFrame.origin.y) > 2) continue;
    if(fabs(b.size.width - axFrame.size.width) > 2 || fabs(b.size.height - axFrame.size.height) > 2) continue;
    if(matched) return NO;
    matched = [w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
  }
  if(matched) *outWin = matched;
  return matched != 0;
}
static id cuResolvePathTarget(pid_t pid, NSDictionary *t);
static void cuValidateElementIdentity(AXUIElementRef el, NSDictionary *target);
static BOOL cuElementWindow(id element, pid_t preferPid, uint32_t *outWin, pid_t *outOwner, NSString **outRole);
static AXError cuAXWindowNumber(AXUIElementRef el, uint32_t *number) {
  static AXError (*bridge)(AXUIElementRef,uint32_t *)=NULL;
  static dispatch_once_t once;
  dispatch_once(&once,^{ bridge=dlsym(RTLD_DEFAULT,"_AXUIElementGetWindow"); });
  return bridge?bridge(el,number):kAXErrorAttributeUnsupported;
}
static BOOL cuElementMinimized(id element) {
  for(int depth=0; element && depth<64; depth++) {
    if([attr((__bridge AXUIElementRef)element,@"AXRole") isEqual:@"AXWindow"]) {
      id minimized=attr((__bridge AXUIElementRef)element,@"AXMinimized");
      return [minimized isKindOfClass:NSNumber.class] && [minimized boolValue];
    }
    element=attr((__bridge AXUIElementRef)element,@"AXParent");
  }
  return NO;
}
static BOOL cuObservedWindow(NSDictionary *observed, pid_t pid, CGPoint point, uint32_t *outWin, CGRect *outFrame) {
  NSDictionary *f = observed[@"frame"];
  CGRect expected = CGRectMake([f[@"x"] doubleValue],[f[@"y"] doubleValue],[f[@"w"] doubleValue],[f[@"h"] doubleValue]);
  uint32_t number = [observed[@"id"] unsignedIntValue];
  pid_t owner = 0;
  CGRect actual = CGRectZero;
  if([observed[@"pid"] intValue] != pid || !number || !cuWindowInfoForNumber(number,&actual,&owner) || owner != pid
     || !CGRectEqualToRect(expected,actual) || !CGRectContainsPoint(actual,point))
    @throw [NSException exceptionWithName:@"stale" reason:@"captured window moved, closed or changed ownership; capture it again before input; no input was sent" userInfo:nil];
  *outWin = number;
  *outFrame = actual;
  return YES;
}
static void cuWindowChord(cuBgLease *lease, CGKeyCode code, CGEventFlags flags) {
  cuCheckCancelled();
  for(int down = 1; down >= 0; down--) {
    CGEventRef event = CGEventCreateKeyboardEvent(NULL,code,down);
    CGEventSetFlags(event,flags);
    cuPostEventRecord(lease,event,3);
    CFRelease(event);
    usleep(30000);
  }
}
/** Whether the app's AXFocusedWindow is the window numbered wid. */
static BOOL cuAppKeyWindowIs(pid_t pid, uint32_t wid) {
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, 1.0);
  id window = attr(app, @"AXFocusedWindow");
  CFRelease(app);
  uint32_t number = 0;
  return window && cuElementWindow(window, pid, &number, nil, nil) && number == wid;
}
static BOOL cuFrame(AXUIElementRef el, CGRect *out);
static NSArray *cuProcessInstance(pid_t pid);
static void cuRefusePointerToolkit(void) {
  @throw [NSException exceptionWithName:@"pointer_reading_toolkit" reason:@"pointer_reading_toolkit: this toolkit cannot reliably deliver a background pointer action to the requested point. No input was sent; use observed element refs, keyboard navigation or a separate computer." userInfo:nil];
}
static BOOL cuImageFollowsCursor(NSString *file) { return [file hasPrefix:@"libvclplug_osx"] && [file hasSuffix:@".dylib"]; }
static NSDictionary *cuPointerToolkit(NSRunningApplication *app) {
  static NSMutableDictionary<NSNumber *, NSDictionary *> *cuToolkitCache = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ cuToolkitCache = [NSMutableDictionary dictionary]; });
  pid_t pid = app.processIdentifier;
  NSArray *started = cuProcessInstance(pid);
  double now = NSProcessInfo.processInfo.systemUptime;
  if(pid > 0 && started) {
    @synchronized(cuToolkitCache) {
      NSDictionary *cached = cuToolkitCache[@(pid)];
      if(cached && [cached[@"started"] isEqual:started]) {
        BOOL stickyChromium = [cached[@"chromium"] boolValue];
        if(stickyChromium || now - [cached[@"at"] doubleValue] < 15.0) {
          return @{@"chromium":@(stickyChromium), @"follows_cursor":cached[@"follows_cursor"]?:@NO};
        }
      }
    }
  }
  BOOL chromium=[app.bundleIdentifier.lowercaseString containsString:@"chrome"] || [app.bundleIdentifier.lowercaseString containsString:@"chromium"];
  BOOL followsCursor=NO;
  for(int flavor=22;flavor>=8;flavor-=14) {
    uint64_t address=0;
    BOOL readAny=NO;
    for(int i=0;i<65536;i++) {
      struct proc_regionwithpathinfo region={0};
      int n=proc_pidinfo(pid,flavor,address,&region,sizeof(region));
      if(n!=(int)sizeof(region)) break;
      readAny=YES;
      NSString *image=[NSString stringWithUTF8String:region.prp_vip.vip_path]?:@"";
      NSString *file=image.lastPathComponent.lowercaseString;
      if([image containsString:@"/Tk.framework/"] || ([file hasPrefix:@"_tkinter"] && [file hasSuffix:@".so"]) ||
         (([file hasPrefix:@"libtk"] || [file hasPrefix:@"libtcl9tk"]) && [file hasSuffix:@".dylib"]))
        cuRefusePointerToolkit();
      if(cuImageFollowsCursor(file)) followsCursor=YES;
      if([image containsString:@"/Electron Framework.framework/"] || [image containsString:@"/Chromium Framework.framework/"] || [image containsString:@"/Google Chrome Framework.framework/"]) chromium=YES;
      uint64_t next=region.prp_prinfo.pri_address+region.prp_prinfo.pri_size;
      if(next<=address) break;
      address=next;
    }
    if(readAny) break;
  }
  if(pid > 0 && started) {
    @synchronized(cuToolkitCache) {
      if(cuToolkitCache.count >= 64) [cuToolkitCache removeAllObjects];
      cuToolkitCache[@(pid)] = @{@"chromium":@(chromium), @"follows_cursor":@(followsCursor), @"started":started, @"at":@(now)};
    }
  }
  return @{@"chromium":@(chromium), @"follows_cursor":@(followsCursor)};
}
static NSSet *cuDragWindows(pid_t pid);
static NSDictionary *cuPointerContext(NSRunningApplication *inputApp, NSDictionary *args, NSMutableDictionary *elements) {
  if(cuDragWindows(inputApp.processIdentifier).count)
    @throw [NSException exceptionWithName:@"drag_session_active" reason:@"drag_session_active: the target already has a native drag session; finish it before sending another pointer gesture" userInfo:nil];
  NSArray *steps=args[@"steps"];
  if(![steps isKindOfClass:NSArray.class] || !steps.count || steps.count>400)
    @throw [NSException exceptionWithName:@"args" reason:@"bg_pointer needs 1..400 steps" userInfo:nil];
  CGPoint anchor=CGPointMake([steps[0][@"x"] doubleValue],[steps[0][@"y"] doubleValue]);
  uint32_t winNum=0; CGRect frame=CGRectZero; BOOL found=NO;
  if(args[@"observed_window"]) found=cuObservedWindow(args[@"observed_window"],inputApp.processIdentifier,anchor,&winNum,&frame);
  else if([args[@"target"][@"type"] isEqual:@"element"]) {
    id el=cuResolvePathTarget(inputApp.processIdentifier,args[@"target"]);
    if(!el) @throw [NSException exceptionWithName:@"stale" reason:@"element is no longer available; observe again" userInfo:nil];
    cuValidateElementIdentity((__bridge AXUIElementRef)el,args[@"target"]);
    if(cuElementMinimized(el)) @throw [NSException exceptionWithName:@"window_minimized" reason:@"window_minimized: the element is in a minimized window, which takes no pointer input. No input was sent; use an advertised accessibility action, or ask the person to restore the window." userInfo:nil];
    CGRect elFrame=CGRectZero;
    if(!cuFrame((__bridge AXUIElementRef)el,&elFrame) || !CGRectContainsPoint(CGRectInset(elFrame,-2.0,-2.0),anchor))
      @throw [NSException exceptionWithName:@"stale" reason:@"element_stale: element moved since observation; observe again" userInfo:nil];
    found=cuElementWindow(el,inputApp.processIdentifier,&winNum,nil,nil) && cuWindowInfoForNumber(winNum,&frame,nil) && CGRectContainsPoint(frame,anchor);
  } else found=cuWindowAtPointForPid(inputApp.processIdentifier,anchor,&winNum,&frame);
  if(!found && [args[@"target"][@"type"] isEqual:@"element"]) @throw [NSException exceptionWithName:@"window" reason:@"the element is outside the visible part of its window; no input was sent. Scroll it into view and observe again." userInfo:nil];
  if(!found) @throw [NSException exceptionWithName:@"window" reason:@"no window of the bound application covers the start point; no input was sent" userInfo:nil];
  for(NSDictionary *step in steps) {
    double x=[step[@"x"] doubleValue],y=[step[@"y"] doubleValue];
    if(![step[@"x"] isKindOfClass:NSNumber.class] || ![step[@"y"] isKindOfClass:NSNumber.class] || !isfinite(x) || !isfinite(y) || !CGRectContainsPoint(frame,CGPointMake(x,y)))
      @throw [NSException exceptionWithName:@"window" reason:@"every pointer step must remain inside the same bound window; no input was sent" userInfo:nil];
  }
  NSMutableDictionary *context=[cuPointerToolkit(inputApp) mutableCopy];
  if([context[@"follows_cursor"] boolValue]) cuRefusePointerToolkit();
  context[@"pid"]=@(inputApp.processIdentifier);
  context[@"window"]=@{@"id":@(winNum),@"x":@(frame.origin.x),@"y":@(frame.origin.y),@"w":@(frame.size.width),@"h":@(frame.size.height)};
  AXUIElementRef ax=AXUIElementCreateApplication(inputApp.processIdentifier);
  axPrepare(ax);
  @try {
    NSArray *axWins=attr(ax,@"AXWindows")?:@[];
    id matchedWin=nil;
    for(id w in axWins) {
      CGRect f=CGRectZero;
      if(!cuFrame((__bridge AXUIElementRef)w,&f)) continue;
      uint32_t ew=0; pid_t eo=0;
      if(cuElementWindow(w,inputApp.processIdentifier,&ew,&eo,NULL) && ew==winNum && (eo==0 || eo==inputApp.processIdentifier) && !cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,f,ew)) {
        matchedWin=w; break;
      }
    }
    if(!matchedWin) {
      for(id w in axWins) {
        CGRect f=CGRectZero;
        if(!cuFrame((__bridge AXUIElementRef)w,&f)) continue;
        uint32_t ew=0; pid_t eo=0;
        BOOL gotWin=cuElementWindow(w,inputApp.processIdentifier,&ew,&eo,NULL);
        if(cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,f,gotWin?ew:0)) continue;
        if(!cuRectsMatchTolerance(f,frame,2.0)) continue;
        matchedWin=w; break;
      }
    }
    if(matchedWin) {
      id w=matchedWin;
      if(elements) elements[@"window"]=w;
      context[@"title"]=attr((__bridge AXUIElementRef)w,@"AXTitle")?:@"";
      NSArray *sheets=attr((__bridge AXUIElementRef)w,@"AXSheets");
      if(sheets.count && [context[@"chromium"] boolValue])
        @throw [NSException exceptionWithName:@"modal" reason:@"window blocked by modal sheet; observe and handle the dialog first" userInfo:nil];
      NSMutableArray *queue=[NSMutableArray arrayWithObject:w];
      NSMutableArray<NSNumber *> *parentWeb=[NSMutableArray arrayWithObject:@(-1)];
      NSMutableArray *webNodes=[NSMutableArray array];
      NSMutableArray<NSDictionary *> *webDicts=[NSMutableArray array];
      NSMutableArray<NSNumber *> *webParents=[NSMutableArray array];
      NSInteger bestWebIdx=-1;
      for(NSUInteger i=0;i<queue.count && i<4000;i++) {
        AXUIElementRef node=(__bridge AXUIElementRef)queue[i];
        NSInteger curParent=parentWeb[i].integerValue;
        CGRect b;
        BOOL hasFrame=cuFrame(node,&b);
        if(hasFrame && b.size.width>0 && b.size.height>0 && !CGRectContainsPoint(CGRectInset(b,-2.0,-2.0),anchor)) continue;
        NSInteger childParent=curParent;
        if([attr(node,@"AXRole") isEqual:@"AXWebArea"] && hasFrame && CGRectContainsPoint(b,anchor)) {
          if(bestWebIdx>=0 && curParent!=bestWebIdx) {
            @throw [NSException exceptionWithName:@"window" reason:@"multiple web surfaces cover this point; the target is ambiguous" userInfo:nil];
          }
          id url=attr(node,@"AXURL");
          NSDictionary *wd=@{@"x":@(b.origin.x),@"y":@(b.origin.y),@"w":@(b.size.width),@"h":@(b.size.height),@"title":attr(node,@"AXTitle")?:@"",@"url":[url isKindOfClass:NSURL.class]?[url absoluteString]:([url isKindOfClass:NSString.class]?url:@"")};
          NSInteger idx=(NSInteger)webDicts.count;
          [webNodes addObject:(__bridge id)node];
          [webDicts addObject:wd];
          [webParents addObject:@(curParent)];
          bestWebIdx=idx;
          childParent=idx;
        }
        if(queue.count<4000) {
          for(id kid in attr(node,@"AXChildren")?:@[]) {
            if(queue.count>=4000) break;
            [queue addObject:kid];
            [parentWeb addObject:@(childParent)];
          }
        }
      }
      if(bestWebIdx>=0) {
        if(elements) elements[@"web"]=webNodes[bestWebIdx];
        context[@"web"]=webDicts[bestWebIdx];
        NSMutableArray *chain=[NSMutableArray array];
        for(NSInteger wi=bestWebIdx; wi>=0; wi=webParents[wi].integerValue) [chain addObject:webDicts[wi]];
        if(chain.count>1) context[@"web_chain"]=chain;
      }
    }
  } @finally { CFRelease(ax); }
  return context;
}
static NSDictionary *cuValidatePointerLease(void) {
  cuCheckCancelled();
  if(!AXIsProcessTrusted()) @throw [NSException exceptionWithName:@"permission" reason:@"Accessibility permission was revoked; no further input is allowed" userInfo:nil];
  if(cuScreenLocked()) @throw [NSException exceptionWithName:@"screen_locked" reason:@"screen_locked: the Mac is locked; no further input is allowed" userInfo:nil];
  if(cuPointerLeaseApp.terminated) @throw [NSException exceptionWithName:@"stale" reason:@"the pointer application exited; observe before retrying" userInfo:nil];
  pid_t pid=[cuPointerLeaseContext[@"pid"] intValue];
  NSDictionary *w=cuPointerLeaseContext[@"window"],*web=cuPointerLeaseContext[@"web"];
  CGRect expected=CGRectMake([w[@"x"] doubleValue],[w[@"y"] doubleValue],[w[@"w"] doubleValue],[w[@"h"] doubleValue]),actual;
  pid_t owner=0;
  if(!cuWindowInfoForNumber([w[@"id"] unsignedIntValue],&actual,&owner) || owner!=pid || !CGRectEqualToRect(expected,actual))
    @throw [NSException exceptionWithName:@"stale" reason:@"the pointer window moved, closed or changed ownership; observe before retrying" userInfo:nil];
  if(cuDragWindows(pid).count) @throw [NSException exceptionWithName:@"drag_session_active" reason:@"drag_session_active: a native drag session started; no further pointer input is allowed" userInfo:nil];
  AXUIElementRef window=(__bridge AXUIElementRef)cuPointerLeaseElements[@"window"];
  AXUIElementRef surface=(__bridge AXUIElementRef)cuPointerLeaseElements[@"web"];
  if(!window || !surface || [attr(window,@"AXSheets") count] || ![attr(surface,@"AXRole") isEqual:@"AXWebArea"])
    @throw [NSException exceptionWithName:@"stale" reason:@"the pointer web surface changed or is blocked by a sheet; observe before retrying" userInfo:nil];
  CGRect b;
  id url=attr(surface,@"AXURL"),title=attr(surface,@"AXTitle")?:@"";
  NSString *text=[url isKindOfClass:NSURL.class]?[url absoluteString]:([url isKindOfClass:NSString.class]?url:@"");
  if(!web || !cuFrame(surface,&b) || !CGRectEqualToRect(b,CGRectMake([web[@"x"] doubleValue],[web[@"y"] doubleValue],[web[@"w"] doubleValue],[web[@"h"] doubleValue])) || ![title isEqual:web[@"title"]] || ![text isEqual:web[@"url"]])
    @throw [NSException exceptionWithName:@"stale" reason:@"the pointer web surface geometry, title or URL changed; observe before retrying" userInfo:nil];
  return @{@"validated":@YES};
}
static NSSet *cuDragWindows(pid_t pid) {
  NSMutableSet *ids=[NSMutableSet set];
  NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID));
  for(NSDictionary *w in windows) if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue]==pid && [w[(__bridge NSString *)kCGWindowLayer] intValue]==kCGDraggingWindowLevel)
    [ids addObject:w[(__bridge NSString *)kCGWindowNumber]];
  return ids;
}
static uint64_t cuDemoSeed(void);
static double cuDemoRandRange(uint64_t *rng, double lo, double hi);
static void cuDemoSleepMs(double ms);
static NSArray<NSDictionary *> *cuDemoPlanScroll(int totalDxPx, int totalDyPx, uint64_t *rng);
static id cuScrollBar(AXUIElementRef el, BOOL horizontal);
static BOOL cuSettable(AXUIElementRef el, NSString *name);
static void cuSearch(AXUIElementRef el, CGPoint p, int depth, int *budget, id *best, double *bestArea, NSString *operation);
static CFAbsoluteTime cuSearchUntil=0;
static id cuChildAt(id parent, NSUInteger at) {
  id child=nil;
  for(int pass=0; pass<2; pass++) {
    NSArray *kids=parent?attr((__bridge AXUIElementRef)parent,@"AXChildren"):nil;
    if(![kids isKindOfClass:NSArray.class] || at>=kids.count) return pass?child:nil;
    child=kids[at];
    if(attr((__bridge AXUIElementRef)child,@"AXRole")) break;
  }
  return child;
}
static BOOL cuIsOverlay(NSString *role) { return [@[@"AXSheet",@"AXPopover",@"AXMenu"] containsObject:role?:@""]; }
static NSArray *cuScrollBarsAbove(id start, BOOL horizontal, BOOL *overlay) {
  NSMutableArray *bars=[NSMutableArray array];
  id cur=start;
  for(int i=0; cur && i<64 && bars.count<4; i++) {
    AXUIElementRef node=(__bridge AXUIElementRef)cur;
    NSString *role=attr(node,@"AXRole");
    id bar=cuScrollBar(node,horizontal);
    if(bar && ![bars containsObject:bar] && attr((__bridge AXUIElementRef)bar,@"AXValue")) [bars addObject:bar];
    if(cuIsOverlay(role)) { *overlay=YES; break; }
    if([role isEqual:@"AXWindow"]) break;
    cur=attr(node,@"AXParent");
  }
  return bars;
}
static BOOL cuHolds(id container, id wanted, CGPoint p, int depth, int *budget) {
  if([container isEqual:wanted]) return YES;
  if(depth>24 || (*budget)--<=0 || (cuSearchUntil && CFAbsoluteTimeGetCurrent()>cuSearchUntil)) return NO;
  CGRect frame;
  if(cuFrame((__bridge AXUIElementRef)container,&frame) && !CGRectContainsPoint(frame,p)) return NO;
  for(id kid in attr((__bridge AXUIElementRef)container,@"AXChildren")) if(cuHolds(kid,wanted,p,depth+1,budget)) return YES;
  return NO;
}
static NSArray *cuScrollBarsIn(id window, id hit, CGPoint p, BOOL horizontal, BOOL *mayWrite) {
  BOOL overlay=NO;
  *mayWrite=YES;
  NSArray *bars=cuScrollBarsAbove(hit,horizontal,&overlay);
  if(bars.count || overlay) return bars;
  NSString *operation=horizontal?@"scroll-horizontal":@"scroll-vertical";
  int budget=600; double area=0; id best=nil;
  BOOL whole=!hit || [hit isEqual:window] || [@[@"AXWindow",@"AXApplication"] containsObject:attr((__bridge AXUIElementRef)hit,@"AXRole")?:@""];
  cuSearchUntil=CFAbsoluteTimeGetCurrent()+0.25;
  if(!whole) cuSearch((__bridge AXUIElementRef)hit,p,0,&budget,&best,&area,operation);
  if(!best && window) {
    BOOL sheet=[attr((__bridge AXUIElementRef)window,@"AXSheets") count]>0;
    for(id kid in attr((__bridge AXUIElementRef)window,@"AXChildren")) if([attr((__bridge AXUIElementRef)kid,@"AXRole") isEqual:@"AXSheet"]) sheet=YES;
    if(!sheet) {
      cuSearch((__bridge AXUIElementRef)window,p,0,&budget,&best,&area,operation);
      if(best && !whole) *mayWrite=cuHolds(best,hit,p,0,&budget);
    }
  }
  if(budget<=0 || CFAbsoluteTimeGetCurrent()>cuSearchUntil) *mayWrite=NO;
  cuSearchUntil=0;
  return best?cuScrollBarsAbove(best,horizontal,&overlay):bars;
}
static NSArray *cuScrollBarsAt(pid_t pid, uint32_t wid, CGPoint p, BOOL horizontal, BOOL *mayWrite) {
  AXUIElementRef app=AXUIElementCreateApplication(pid), hit=NULL;
  AXUIElementSetMessagingTimeout(app,1.0);
  AXError error=AXUIElementCopyElementAtPosition(app,p.x,p.y,&hit);
  id found=error==kAXErrorSuccess?CFBridgingRelease(hit):nil, window=nil;
  for(id w in attr(app,@"AXWindows")?:@[]) if(wid && cuWindowIdForAX(w,pid)==wid) { window=w; break; }
  NSArray *bars=cuScrollBarsIn(window,found,p,horizontal,mayWrite);
  CFRelease(app);
  return bars;
}
static BOOL cuScrollUnit(id value) {
  return [value isKindOfClass:NSNumber.class] && [value doubleValue]>=0 && [value doubleValue]<=1;
}
static BOOL cuScrollAtEnd(id value, BOOL forward) {
  return cuScrollUnit(value) && (forward?[value doubleValue]>=1-1e-6:[value doubleValue]<=1e-6);
}
static BOOL cuScrollMoved(id before, id after, BOOL forward) {
  if(![before isKindOfClass:NSNumber.class] || ![after isKindOfClass:NSNumber.class]) return before && after && ![before isEqual:after];
  return forward?[after doubleValue]>[before doubleValue]:[after doubleValue]<[before doubleValue];
}
static id cuScrollSettled(AXUIElementRef bar, id before, BOOL forward, NSNumber *goal) {
  id after=attr(bar,@"AXValue");
  for(int i=0; i<13 && !cuScrollMoved(before,after,forward); i++) { usleep(30000); cuCheckCancelled(); after=attr(bar,@"AXValue"); }
  if(!cuScrollMoved(before,after,forward)) return after;
  for(int i=0, still=0; i<30 && still<(goal?8:3); i++) {
    if(goal && [after isKindOfClass:NSNumber.class] && fabs([after doubleValue]-goal.doubleValue)<0.002) break;
    usleep(30000); cuCheckCancelled();
    id next=attr(bar,@"AXValue");
    still=next && [next isEqual:after]?still+1:0;
    after=next?:after;
  }
  return after;
}
static BOOL cuWriteScroll(AXUIElementRef bar, id before, BOOL forward, NSInteger count, id __strong *after) {
  if(!cuScrollUnit(before) || !cuSettable(bar,@"AXValue")) return NO;
  NSNumber *value=@(MAX(0,MIN(1,[before doubleValue]+(forward?1:-1)*0.05*count)));
  for(int attempt=0; attempt<2; attempt++) {
    cuCheckCancelled();
    if(AXUIElementSetAttributeValue(bar,kAXValueAttribute,(__bridge CFTypeRef)value)!=kAXErrorSuccess) return NO;
    *after=cuScrollSettled(bar,before,forward,value);
    if(cuScrollMoved(before,*after,forward)) return YES;
  }
  return NO;
}
static void cuReportScroll(NSMutableDictionary *receipt, id before, id after, BOOL forward) {
  if(!before || !after) return;
  BOOL moved=cuScrollMoved(before,after,forward);
  receipt[@"before"]=before; receipt[@"after"]=after; receipt[@"verified"]=moved?@YES:@NO;
  if(!moved && ![before isEqual:after]) return;
  receipt[@"moved"]=moved?@YES:@NO;
  if(moved) return;
  receipt[@"note"]=cuScrollAtEnd(before,forward)?@"This scrollbar is already at the end in this direction, so it did not move."
    :@"Nothing moved: this app ignored background scrolling here. Use focus on the list, then key with pagedown or pageup.";
}
static NSDictionary *cuBgPointer(NSRunningApplication *inputApp, NSDictionary *args) {
  if(!cuResolveBgPointer())
    @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:@"window-routed background pointer is unavailable: SLPSPostEventRecordTo/CGEventSetWindowLocation not resolvable via SkyLight; no input was sent" userInfo:nil];
  NSMutableDictionary *elements=[args[@"prepare_only"] boolValue]?[NSMutableDictionary dictionary]:nil;
  NSDictionary *context=cuPointerContext(inputApp,args,elements);
  NSArray *steps=args[@"steps"];
  CGPoint anchor=CGPointMake([steps[0][@"x"] doubleValue],[steps[0][@"y"] doubleValue]);
  uint32_t winNum=[context[@"window"][@"id"] unsignedIntValue];
  CGRect frame=CGRectMake([context[@"window"][@"x"] doubleValue],[context[@"window"][@"y"] doubleValue],[context[@"window"][@"w"] doubleValue],[context[@"window"][@"h"] doubleValue]);
  if([args[@"prepare_only"] boolValue]) {
    if(![args[@"input_lease"] boolValue] || ![args[@"owner_pipe"] boolValue]) @throw [NSException exceptionWithName:@"args" reason:@"a prepared pointer route needs a live input owner" userInfo:nil];
    cuPointerLeaseContext=context; cuPointerLeaseElements=elements; cuPointerLeaseApp=inputApp;
    NSMutableDictionary *ready=[context mutableCopy]; ready[@"action_sent"]=@NO; ready[@"input_prepared"]=@YES; return ready;
  }
  BOOL dragging=NO,hover=YES;
  for(NSDictionary *step in steps) {
    int type=[step[@"type"] intValue];
    if(type==kCGEventLeftMouseDragged || type==kCGEventRightMouseDragged || type==kCGEventOtherMouseDragged) dragging=YES;
    if(type!=kCGEventMouseMoved || step[@"scroll"]) hover=NO;
  }
  if([context[@"chromium"] boolValue] && (dragging || hover))
    @throw [NSException exceptionWithName:@"chromium_pointer_unavailable" reason:@"chromium_pointer_unavailable: this Chromium gesture needs the renderer input route; update the helper and plugin together. No routed mouse event was sent." userInfo:nil];
  NSSet *dragBefore=cuDragWindows(inputApp.processIdentifier);
  if(dragging && dragBefore.count) @throw [NSException exceptionWithName:@"drag_session_active" reason:@"drag_session_active: the target already has a native drag session; finish it before sending another gesture" userInfo:nil];
  int heldType=0,heldButton=0; CGPoint heldPoint=anchor;
  // A secondary or middle press usually opens a menu, and a menu takes the
  // person's key focus, so it waits for a gap in their typing first.
  double yieldMs = 0;
  for(NSDictionary *step in steps) {
    int type = [step[@"type"] intValue];
    if(type == kCGEventRightMouseDown || type == kCGEventOtherMouseDown) { yieldMs = cuYieldToUser(args); break; }
  }
  NSArray *wheelStep=[steps[0][@"scroll"] isKindOfClass:NSArray.class]?steps[0][@"scroll"]:nil;
  BOOL wheelAcross=wheelStep.count>1 && [wheelStep[1] intValue]==0;
  BOOL wheelForward=wheelStep.count>1 && [wheelStep[wheelAcross?0:1] intValue]<0;
  BOOL wheelMayWrite=NO;
  NSArray *wheelBars=wheelStep.count>1?cuScrollBarsAt(inputApp.processIdentifier,winNum,anchor,wheelAcross,&wheelMayWrite):@[];
  cuBgLease lease;
  NSString *why = nil;
  if(!cuBgLeaseBegin(inputApp, winNum, NO, args, &lease, &why))
    @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:why userInfo:nil];
  BOOL demoMode = [args[@"demo_mode"] boolValue];
  uint64_t demoRng = cuDemoSeed();
  BOOL menuLeaseHeld = NO;
  NSMutableArray *wheelBefore=[NSMutableArray array];
  for(id bar in wheelBars) [wheelBefore addObject:attr((__bridge AXUIElementRef)bar,@"AXValue")?:NSNull.null];
  @try {
    if(args[@"observed_window"]) cuObservedWindow(args[@"observed_window"],inputApp.processIdentifier,anchor,&winNum,&frame);
    BOOL primed = NO;
    for(NSUInteger idx = 0; idx < steps.count; idx++) {
      NSDictionary *step = steps[idx];
      cuCheckCancelled();
      CGRect current; pid_t owner=0;
      if(!cuWindowInfoForNumber(winNum,&current,&owner) || owner!=inputApp.processIdentifier || !CGRectEqualToRect(current,frame))
        @throw [NSException exceptionWithName:@"stale" reason:@"pointer window moved, closed or changed ownership during the gesture; observe before retrying" userInfo:nil];
      BOOL didDemoSleep = NO;
      if([step[@"scroll"] isKindOfClass:NSArray.class]) {
        if(demoMode) {
          int totalDxPx = 0, totalDyPx = 0;
          CGPoint sp = CGPointMake([step[@"x"] doubleValue], [step[@"y"] doubleValue]);
          NSUInteger endIdx = idx;
          while(endIdx < steps.count && [steps[endIdx][@"scroll"] isKindOfClass:NSArray.class]) {
            double sx = [steps[endIdx][@"x"] doubleValue], sy = [steps[endIdx][@"y"] doubleValue];
            if(endIdx > idx && hypot(sx - sp.x, sy - sp.y) > 4.0) break;
            NSArray *sd = steps[endIdx][@"scroll"];
            if(sd.count >= 2) {
              totalDxPx += [sd[0] intValue] * 40;
              totalDyPx += [sd[1] intValue] * 40;
            }
            endIdx += 1;
          }
          idx = endIdx - 1;
          NSArray<NSDictionary *> *scrollFrames = cuDemoPlanScroll(totalDxPx, totalDyPx, &demoRng);
          for(NSDictionary *sf in scrollFrames) {
            cuCheckCancelled();
            if(!cuWindowInfoForNumber(winNum,&current,&owner) || owner!=inputApp.processIdentifier || !CGRectEqualToRect(current,frame))
              @throw [NSException exceptionWithName:@"stale" reason:@"pointer window moved, closed or changed ownership during the gesture; observe before retrying" userInfo:nil];
            CGEventRef wheel = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, [sf[@"dy"] intValue], [sf[@"dx"] intValue]);
            CGEventSetIntegerValueField(wheel, kCGScrollWheelEventIsContinuous, 1);
            CGEventSetLocation(wheel, sp);
            cuPostEventRecord(&lease, wheel, 3);
            CFRelease(wheel);
            double wms = [sf[@"wait_ms"] doubleValue];
            if(wms > 0.0) cuDemoSleepMs(wms);
          }
          continue;
        }
        NSArray *d = step[@"scroll"];
        // Pixel units: Chromium ignores line-unit wheel events entirely
        // (measured). One notch ≈ one line ≈ 40 px.
        CGEventRef wheel = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, [d[1] intValue] * 40, [d[0] intValue] * 40);
        CGEventSetLocation(wheel, anchor);
        cuPostEventRecord(&lease, wheel, 3);
        CFRelease(wheel);
      } else {
        CGPoint p = CGPointMake([step[@"x"] doubleValue], [step[@"y"] doubleValue]);
        int type = [step[@"type"] intValue], button = [step[@"button"] intValue];
        BOOL press = type == kCGEventLeftMouseDown || type == kCGEventRightMouseDown || type == kCGEventOtherMouseDown;
        BOOL releaseEv = type == kCGEventLeftMouseUp || type == kCGEventRightMouseUp || type == kCGEventOtherMouseUp;
        if(press && !primed) { cuPostPointerPrimer(&lease, p); primed = YES; }
        CGEventRef e = CGEventCreateMouseEvent(NULL, (CGEventType)type, p, (CGMouseButton)button);
        CGEventSetIntegerValueField(e, kCGMouseEventClickState, [step[@"clickState"] longLongValue]);
        BOOL pressed = press || type == kCGEventLeftMouseDragged || type == kCGEventRightMouseDragged || type == kCGEventOtherMouseDragged;
        CGEventSetDoubleValueField(e, 2, pressed ? 1.0 : 0.0);
        CGEventSetIntegerValueField(e, kCGMouseEventButtonNumber, button);
        if(press) { heldType=type; heldButton=button; }
        heldPoint=p;
        cuPostEventRecord(&lease, e, type == kCGEventMouseMoved ? 2 : 3);
        if(releaseEv) heldType=0;
        CFRelease(e);
        if(demoMode) {
          NSDictionary *nextStep = (idx + 1 < steps.count) ? steps[idx + 1] : nil;
          int nextType = nextStep && nextStep[@"scroll"] == nil ? [nextStep[@"type"] intValue] : -1;
          if(press) {
            cuDemoSleepMs(cuDemoRandRange(&demoRng, 25.0, 40.0));
            didDemoSleep = YES;
          } else if(releaseEv) {
            BOOL nextDown = (nextType==kCGEventLeftMouseDown || nextType==kCGEventRightMouseDown || nextType==kCGEventOtherMouseDown);
            if(nextDown) cuDemoSleepMs(cuDemoRandRange(&demoRng, 45.0, 75.0));
            didDemoSleep = YES;
          }
        }
      }
      if(!didDemoSleep) {
        NSNumber *explicitDelay = [step[@"delayMs"] isKindOfClass:NSNumber.class] ? step[@"delayMs"] : nil;
        if(explicitDelay) {
          usleep((useconds_t)MAX(1, MIN(250, [explicitDelay intValue])) * 1000);
        } else if(idx + 1 < steps.count) {
          usleep(6000);
        }
      }
      if(dragging && ![cuDragWindows(inputApp.processIdentifier) isSubsetOfSet:dragBefore]) {
        cuWindowChord(&lease,53,0);
        @throw [NSException exceptionWithName:@"drag_session_detected" reason:@"drag_session_detected: the gesture started a native drag session, which follows the hardware cursor. It was cancelled and released; the requested drop is not confirmed. Observe before using a menu or keyboard alternative; do not replay this drag." userInfo:nil];
      }
    }
    // Menus animate in after the mouse-up, so a click-ending gesture polls
    // briefly. A web popup needs the poll to ride out Chromium's AX rebuild
    // (seconds), which the caller asks for with menu_poll_ms.
    {
      int lastType = -1;
      for(NSDictionary *step in [steps reverseObjectEnumerator]) {
        if([step[@"type"] isKindOfClass:NSNumber.class]) { lastType = [step[@"type"] intValue]; break; }
      }
      BOOL clickEnded = lastType == kCGEventLeftMouseUp || lastType == kCGEventRightMouseUp || lastType == kCGEventOtherMouseUp;
      BOOL explicitPoll = [args[@"menu_poll_ms"] isKindOfClass:NSNumber.class];
      BOOL rightClick = lastType == kCGEventRightMouseUp;
      BOOL deepMenu = explicitPoll || rightClick;
      NSInteger pollMs = explicitPoll
        ? MAX(0, MIN(10000, [args[@"menu_poll_ms"] integerValue]))
        : (rightClick ? 240 : 40);
      NSInteger intervalMs = explicitPoll ? 150 : (rightClick ? 15 : 20);
      menuLeaseHeld = cuMenuOpenForAppDepth(inputApp.processIdentifier, deepMenu);
      if(!menuLeaseHeld && clickEnded && pollMs > 0) {
        NSInteger maxChecks = explicitPoll ? 100 : (rightClick ? 16 : 2);
        double polling = NSProcessInfo.processInfo.systemUptime;
        for(NSInteger waited = 0, checks = 0; waited < pollMs && checks < maxChecks && !menuLeaseHeld; checks++) {
          NSInteger stepMs = MIN(intervalMs, pollMs - waited);
          usleep((useconds_t)(stepMs * 1000));
          cuCheckCancelled();
          waited = (NSInteger)((NSProcessInfo.processInfo.systemUptime - polling) * 1000);
          menuLeaseHeld = cuMenuOpenForAppDepth(inputApp.processIdentifier, deepMenu);
        }
      }
    }
  } @finally {
    if(dragging && ![cuDragWindows(inputApp.processIdentifier) isSubsetOfSet:dragBefore]) {
      for(int down=1;down>=0;down--) {
        CGEventRef escape=CGEventCreateKeyboardEvent(NULL,53,down); CGEventSetFlags(escape,0);
        cuPidPost(lease.postPid,escape,NO); CFRelease(escape);
      }
    }
    if(heldType) {
      CGEventType up=heldType==kCGEventLeftMouseDown?kCGEventLeftMouseUp:heldType==kCGEventRightMouseDown?kCGEventRightMouseUp:kCGEventOtherMouseUp;
      CGEventRef release=CGEventCreateMouseEvent(NULL,up,heldPoint,(CGMouseButton)heldButton);
      cuPostEventRecord(&lease,release,3); CFRelease(release);
    }
    if(menuLeaseHeld) cuFrontLeaseHold(&lease);
  }
  NSMutableDictionary *receipt = [@{@"action_sent":@YES, @"strategy":@"pid-routed", @"pointer_moved":@NO,
           @"front_lease":@NO, @"window":@{@"id":@(lease.postWin)}} mutableCopy];
  if(lease.postPid != lease.targetPid) receipt[@"window_owner_pid"] = @(lease.postPid);
  if(demoMode) receipt[@"demo_mode"] = @YES;
  if(yieldMs > 0) receipt[@"yield_ms"] = @(round(yieldMs));
  if(menuLeaseHeld) { receipt[@"menu_lease_held"] = @YES; receipt[@"menu_holds_key_focus"] = @YES; }
  if(wheelBars.count) {
    NSUInteger pick=NSNotFound, writable=wheelMayWrite && cuScrollUnit(wheelBefore[0]) && !cuScrollAtEnd(wheelBefore[0],wheelForward)?0:NSNotFound;
    for(int i=0; i<(writable==NSNotFound?3:13) && pick==NSNotFound; i++) {
      usleep(30000); cuCheckCancelled();
      for(NSUInteger k=0; k<wheelBars.count && pick==NSNotFound; k++) {
        id now=attr((__bridge AXUIElementRef)wheelBars[k],@"AXValue");
        if(now && ![now isEqual:wheelBefore[k]]) pick=k;
      }
    }
    NSUInteger k=pick!=NSNotFound?pick:writable!=NSNotFound?writable:0;
    AXUIElementRef bar=(__bridge AXUIElementRef)wheelBars[k];
    id after=pick!=NSNotFound?cuScrollSettled(bar,wheelBefore[k],wheelForward,nil):attr(bar,@"AXValue");
    if(pick==NSNotFound && writable!=NSNotFound && [wheelBefore[k] isEqual:after]
       && cuWriteScroll(bar,wheelBefore[k],wheelForward,MIN(100,(NSInteger)steps.count),&after)) receipt[@"strategy"]=@"a11y";
    cuReportScroll(receipt,wheelBefore[k],after,wheelForward);
  }
  return receipt;
}
static id attr(AXUIElementRef el, NSString *name) {
#ifdef CU_TEST
  // The observation fixture exercises the real walker without reading a GUI.
  if([(__bridge id)el isKindOfClass:NSDictionary.class]) {
    NSDictionary *fake=(__bridge NSDictionary *)el;
    static NSMutableSet *listed=nil;
    if(!listed) listed=[NSMutableSet set];
    if([name isEqual:@"AXChildren"] && fake[@"AXChildrenLater"]) {
      NSValue *key=[NSValue valueWithNonretainedObject:fake];
      if([listed containsObject:key]) return fake[@"AXChildrenLater"];
      [listed addObject:key];
    }
    return fake[name];
  }
#endif
  CFTypeRef out = NULL;
  AXError e = AXUIElementCopyAttributeValue(el, (__bridge CFStringRef)name, &out);
  return e == kAXErrorSuccess ? CFBridgingRelease(out) : nil;
}
/**
 * Opt the target into full accessibility. Chromium-family apps (Chrome,
 * Electron) and WebKit content do not vend AXWebArea descendants until an
 * assistive client sets AXEnhancedUserInterface; Firefox-style engines gate
 * behind AXManualAccessibility. Without this an observe returns the chrome
 * of the window — menu bar, toolbar, tab strip — and no page content at all.
 * Apps that do not know these attributes simply refuse the write.
 * Chromium turns page accessibility on two seconds after the last write, and
 * every further write restarts that wait, so a caller that observes in a loop
 * must not repeat it: one write per process per cuWebAskInterval. Each entry
 * is [last write, writes so far]. An app still launching can ignore the first
 * write, so each of the first cuWebAskWaits earns an observe a wait; an app
 * with no page then stops costing one.
 */
static const double cuWebAskInterval=3.0;
static const int cuWebAskWaits=3;
static NSMutableDictionary<NSNumber *, NSArray<NSNumber *> *> *cuWebAsked(void) {
  static NSMutableDictionary *asked=nil; static dispatch_once_t once;
  dispatch_once(&once, ^{ asked=[NSMutableDictionary dictionary]; });
  return asked;
}
static BOOL cuWebAskDue(pid_t pid, double now) {
  NSMutableDictionary *asked=cuWebAsked();
  @synchronized(asked) {
    NSArray<NSNumber *> *entry=asked[@(pid)];
    if(entry && now-entry[0].doubleValue<cuWebAskInterval) return NO;
    if(asked.count>=256) [asked removeAllObjects];
    asked[@(pid)]=@[@(now),@(entry[1].intValue+1)];
    return YES;
  }
}
static void axPrepare(AXUIElementRef app) {
#ifdef CU_TEST
  if([(__bridge id)app isKindOfClass:NSDictionary.class]) return;
#endif
  pid_t pid=0;
  if(AXUIElementGetPid(app,&pid)==kAXErrorSuccess && pid>0 && !cuWebAskDue(pid,NSProcessInfo.processInfo.systemUptime)) return;
  AXUIElementSetAttributeValue(app,(__bridge CFStringRef)@"AXEnhancedUserInterface",kCFBooleanTrue);
  AXUIElementSetAttributeValue(app,(__bridge CFStringRef)@"AXManualAccessibility",kCFBooleanTrue);
}
static void axSetEnhancedUI(AXUIElementRef app, BOOL on) {
#ifdef CU_TEST
  if([(__bridge id)app isKindOfClass:NSMutableDictionary.class]) {
    NSMutableDictionary *fake=(__bridge NSMutableDictionary *)app;
    fake[@"AXEnhancedUserInterface"]=@(on);
    [fake[@"writes"] addObject:on?@"AXEnhancedUserInterface=1":@"AXEnhancedUserInterface=0"];
    return;
  }
#endif
  AXUIElementSetAttributeValue(app,(__bridge CFStringRef)@"AXEnhancedUserInterface",on?kCFBooleanTrue:kCFBooleanFalse);
  pid_t pid=0;
  if(on && AXUIElementGetPid(app,&pid)==kAXErrorSuccess && pid>0) @synchronized(cuWebAsked()) { cuWebAsked()[@(pid)]=@[@(NSProcessInfo.processInfo.systemUptime),@1]; }
}
/**
 * Run window geometry writes with AXEnhancedUserInterface off. While it is on
 * (axPrepare turns it on for every app we observe, and it stays on for the life
 * of that process) AppKit animates each AXPosition/AXSize write over ~200 ms,
 * and a later write cancels the running animation where it stands: a 50 ms
 * position re-assert froze a 1100x800 -> 1600x900 resize at 1232x827. Window
 * managers (Rectangle, yabai) clear the attribute around frame writes for the
 * same reason. It is restored afterwards, even if the writes throw, so content
 * observation of Chromium/WebKit apps keeps working.
 */
static void cuWithoutEnhancedUI(AXUIElementRef app, void (^work)(void)) {
  id eui=attr(app,@"AXEnhancedUserInterface");
  BOOL wasOn=[eui isKindOfClass:NSNumber.class] && [eui boolValue];
  if(wasOn) axSetEnhancedUI(app,NO);
  @try { work(); }
  @finally { if(wasOn) axSetEnhancedUI(app,YES); }
}
static NSString *cuActionNamed(NSArray *names, NSString *wanted) {
  if(![wanted isKindOfClass:NSString.class] || !wanted.length) return nil;
  if([names containsObject:wanted]) return wanted;
  NSString *custom=[NSString stringWithFormat:@"Name:%@\n",wanted], *found=nil;
  for(NSString *name in names) if([name isKindOfClass:NSString.class] && [name hasPrefix:custom]) { if(found) @throw [NSException exceptionWithName:@"action" reason:@"more than one action on this element has that name; use the full name from detail:full" userInfo:nil]; found=name; }
  return found;
}
static NSDictionary *geometry(id v, BOOL size) {
#ifdef CU_TEST
  if ([v isKindOfClass:NSDictionary.class]) return v;
#endif
  if (!v || CFGetTypeID((__bridge CFTypeRef)v) != AXValueGetTypeID()) return nil;
  if (size) { CGSize s; if (AXValueGetValue((__bridge AXValueRef)v,kAXValueCGSizeType,&s) && isfinite(s.width) && isfinite(s.height)) return @{ @"w":@(s.width), @"h":@(s.height) }; }
  else { CGPoint p; if (AXValueGetValue((__bridge AXValueRef)v,kAXValueCGPointType,&p) && isfinite(p.x) && isfinite(p.y)) return @{ @"x":@(p.x), @"y":@(p.y) }; }
  return nil;
}
static double cuNow(void);
#ifdef CU_TEST
static NSUInteger cuTestActionReads = 0;
static NSUInteger cuTestTitleUIFallbacks = 0;
static useconds_t cuTestWalkDelayUs = 0;
#endif
static CFArrayRef cuInfoAttrNames(void) {
  static CFArrayRef names = NULL;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    names = CFBridgingRetain(@[@"AXRole",@"AXSubrole",@"AXValue",@"AXEnabled",@"AXFocused",@"AXTitle",@"AXDescription",@"AXPosition",@"AXSize",@"AXChildren",@"AXIdentifier",@"AXHelp"]);
  });
  return names;
}
static CFArrayRef cuTitleUIElementAttrNames(void) {
  static CFArrayRef names = NULL;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    names = CFBridgingRetain(@[@"AXValue",@"AXTitle"]);
  });
  return names;
}
static BOOL cuIsBlankString(id v) {
  if(![v isKindOfClass:NSString.class]) return YES;
  return [[v stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] length] == 0;
}
static NSString *cuClipNonBlankString(id v, NSUInteger maxLen) {
  if(cuIsBlankString(v)) return nil;
  NSString *s = (NSString *)v;
  return s.length > maxLen ? [s substringToIndex:maxLen] : s;
}
static BOOL cuIsPassiveWrapperMeta(NSDictionary *row) {
  static NSSet *wrapperRoles = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    wrapperRoles = [NSSet setWithArray:@[@"AXGroup", @"AXSplitGroup", @"AXGenericElement", @"AXScrollArea", @"AXLayoutArea", @"AXUnknown"]];
  });
  NSString *role = [row[@"role"] isKindOfClass:NSString.class] ? row[@"role"] : @"";
  if(![wrapperRoles containsObject:role]) return NO;
  if([row[@"focused"] boolValue]) return NO;
  for(NSString *k in @[@"label", @"title", @"description", @"help"]) {
    if(!cuIsBlankString(row[k])) return NO;
  }
  id val = row[@"value"];
  if(val && val != NSNull.null) {
    if([val isKindOfClass:NSString.class]) {
      if(!cuIsBlankString(val)) return NO;
    } else return NO;
  }
  return YES;
}
static BOOL cuIsCollapsedNode(NSDictionary *row) {
  if([row[@"focused"] boolValue]) return NO;
  NSDictionary *sz = [row[@"size"] isKindOfClass:NSDictionary.class] ? row[@"size"] : nil;
  if(!sz) return NO;
  return [sz[@"w"] doubleValue] <= 1.0 || [sz[@"h"] doubleValue] <= 1.0;
}
static NSMutableDictionary *cuInfoEx(AXUIElementRef el, NSInteger index, NSInteger win, NSArray *path, BOOL lazyActions, BOOL skipCollapsed, NSArray * __autoreleasing *outChildren, BOOL *outSkippedEarly) {
  NSMutableDictionary *d = [@{@"index":@(index), @"windowIndex":@(win), @"path":path} mutableCopy];
  static NSArray<NSString *> *keys = nil;
  static NSArray<NSString *> *attrKeys = nil;
  static NSSet *titleFallbackRoles = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    keys = @[@"role",@"subrole",@"value",@"enabled",@"focused"];
    attrKeys = @[@"AXRole",@"AXSubrole",@"AXValue",@"AXEnabled",@"AXFocused"];
    titleFallbackRoles = [NSSet setWithArray:@[@"AXCheckBox",@"AXSwitch",@"AXRadioButton",@"AXButton",@"AXTextField",@"AXPopUpButton",@"AXSlider",@"AXComboBox"]];
  });
  BOOL isFake = NO;
#ifdef CU_TEST
  isFake = [(__bridge id)el isKindOfClass:NSDictionary.class];
#endif
  NSArray *batched = nil;
  if(!isFake) {
    CFArrayRef values = NULL;
    if(AXUIElementCopyMultipleAttributeValues(el, cuInfoAttrNames(), 0, &values) == kAXErrorSuccess && values) {
      NSArray *arr = CFBridgingRelease(values);
      if(arr.count == 12) batched = arr;
    }
  }
  NSArray *kids = nil;
  if(batched) {
    for(NSUInteger i = 0; i < 5; i++) {
      id v = batched[i];
      if([v isKindOfClass:NSString.class]) d[keys[i]] = [v length]>12000 ? [v substringToIndex:12000] : v;
      else if([v isKindOfClass:NSNumber.class]) d[keys[i]] = v;
    }
    id title = batched[5];
    id desc = batched[6];
    id label = ([title isKindOfClass:NSString.class] && [title length]) ? title : ([desc isKindOfClass:NSString.class] ? desc : nil);
    if([label isKindOfClass:NSString.class]) d[@"label"] = label;
    if(label != desc && !cuIsBlankString(desc) && ![desc isEqual:label]) d[@"description"] = cuClipNonBlankString(desc, 512);
    id p = geometry(batched[7], NO), s = geometry(batched[8], YES);
    if(p) d[@"position"] = p; if(s) d[@"size"] = s;
    id rawKids = batched[9];
    if([rawKids isKindOfClass:NSArray.class]) kids = rawKids;
    NSString *ident = cuClipNonBlankString(batched[10], 512);
    if(ident) d[@"identifier"] = ident;
    NSString *help = cuClipNonBlankString(batched[11], 512);
    if(help) d[@"help"] = help;
  } else {
    for(NSUInteger i = 0; i < 5; i++) {
      id v = attr(el, attrKeys[i]);
      if([v isKindOfClass:NSString.class]) d[keys[i]] = [v length]>12000 ? [v substringToIndex:12000] : v;
      else if([v isKindOfClass:NSNumber.class]) d[keys[i]] = v;
    }
    id label = attr(el,@"AXTitle");
    if (![label isKindOfClass:NSString.class] || ![label length]) label = attr(el,@"AXDescription");
    if ([label isKindOfClass:NSString.class]) d[@"label"] = label;
    id described = attr(el,@"AXDescription");
    if(!cuIsBlankString(described) && ![described isEqual:label]) d[@"description"] = cuClipNonBlankString(described, 512);
    id p=geometry(attr(el,@"AXPosition"),NO), s=geometry(attr(el,@"AXSize"),YES);
    if(p) d[@"position"]=p; if(s) d[@"size"]=s;
    if(outChildren != NULL || lazyActions) {
      id rawKids = attr(el, @"AXChildren");
      if([rawKids isKindOfClass:NSArray.class]) kids = rawKids;
    }
    NSString *ident = cuClipNonBlankString(attr(el, @"AXIdentifier"), 512);
    if(ident) d[@"identifier"] = ident;
    NSString *help = cuClipNonBlankString(attr(el, @"AXHelp"), 512);
    if(help) d[@"help"] = help;
  }
  if(outChildren != NULL) *outChildren = kids;
  if(cuIsBlankString(d[@"label"]) && [titleFallbackRoles containsObject:d[@"role"] ?: @""]) {
    id titleEl = attr(el, @"AXTitleUIElement");
    if(titleEl) {
      NSString *fallbackLabel = nil;
#ifdef CU_TEST
      if(isFake && [titleEl isKindOfClass:NSDictionary.class]) {
        cuTestTitleUIFallbacks++;
        id tv = titleEl[@"AXValue"];
        id tt = titleEl[@"AXTitle"];
        if(!cuIsBlankString(tv)) fallbackLabel = tv;
        else if(!cuIsBlankString(tt)) fallbackLabel = tt;
      } else
#endif
      if(!isFake && CFGetTypeID((__bridge CFTypeRef)titleEl) == AXUIElementGetTypeID()) {
        CFArrayRef tVals = NULL;
        if(AXUIElementCopyMultipleAttributeValues((__bridge AXUIElementRef)titleEl, cuTitleUIElementAttrNames(), 0, &tVals) == kAXErrorSuccess && tVals) {
          NSArray *tArr = CFBridgingRelease(tVals);
          if(tArr.count == 2) {
            if(!cuIsBlankString(tArr[0])) fallbackLabel = tArr[0];
            else if(!cuIsBlankString(tArr[1])) fallbackLabel = tArr[1];
          }
        }
      }
      if(fallbackLabel) {
        d[@"label"] = fallbackLabel.length > 12000 ? [fallbackLabel substringToIndex:12000] : fallbackLabel;
      }
    }
    if(cuIsBlankString(d[@"label"]) && !cuIsBlankString(d[@"help"])) {
      d[@"label"] = d[@"help"];
    }
    {
      NSString *windowControl = @{@"AXCloseButton":@"Close", @"AXMinimizeButton":@"Minimize", @"AXZoomButton":@"Zoom", @"AXFullScreenButton":@"Full Screen"}[d[@"subrole"] ?: @""];
      if(windowControl) d[@"label"] = windowControl;
    }
  }
  BOOL earlyPassive = lazyActions && cuIsPassiveWrapperMeta(d) && (kids.count > 0 || [d[@"subrole"] isEqual:@"AXEmptyGroup"]);
  BOOL earlyCollapsed = skipCollapsed && cuIsCollapsedNode(d);
  if(earlyPassive || earlyCollapsed) {
    d[@"actions"] = @[];
    if(outSkippedEarly != NULL) *outSkippedEarly = YES;
    return d;
  }
  if(outSkippedEarly != NULL) *outSkippedEarly = NO;
  CFArrayRef actions=NULL;
#ifdef CU_TEST
  if(isFake) {
    cuTestActionReads++;
    d[@"actions"]=attr(el,@"actions")?:attr(el,@"AXActions")?:@[];
  } else
#endif
  if(AXUIElementCopyActionNames(el,&actions)==kAXErrorSuccess) d[@"actions"]=CFBridgingRelease(actions);
  else d[@"actions"]=@[];
  return d;
}
static NSDictionary *info(AXUIElementRef el, NSInteger index, NSInteger win, NSArray *path) {
  return cuInfoEx(el, index, win, path, NO, NO, NULL, NULL);
}
static NSArray *cuProcessInstance(pid_t pid) {
  struct proc_bsdinfo info={0};
  if(pid<=0 || proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,sizeof(info))!=(int)sizeof(info) || info.pbi_pid!=pid) return nil;
  return @[@(info.pbi_start_tvsec),@(info.pbi_start_tvusec)];
}
static NSString *cuIdentityLine(NSDictionary *row) {
  return [NSString stringWithFormat:@"%@\x1f%@\x1f%@\x1f%@\x1f%@\x1f%@",row[@"role"]?:@"",row[@"label"]?:@"",row[@"value"]?:@"",row[@"identifier"]?:@"",row[@"description"]?:@"",row[@"help"]?:@""];
}
static NSString *cuIdentifierKey(NSDictionary *row) {
  return [NSString stringWithFormat:@"%@\x1f%@",row[@"role"]?:@"",row[@"identifier"]?:@""];
}
static NSArray *cuRowContents(id row) {
  if(!row || ![attr((__bridge AXUIElementRef)row,@"AXRole") isEqual:@"AXRow"]) return nil;
  NSMutableArray *lines=[NSMutableArray arrayWithObject:cuIdentityLine(info((__bridge AXUIElementRef)row,0,0,@[]))], *queue=[NSMutableArray arrayWithObject:row];
  for(NSUInteger at=0; at<queue.count; at++) {
    if(at>40) return nil;
    NSArray *kids=attr((__bridge AXUIElementRef)queue[at],@"AXChildren");
    for(NSUInteger i=0; [kids isKindOfClass:NSArray.class] && i<kids.count; i++) {
      NSDictionary *seen=info((__bridge AXUIElementRef)kids[i],0,0,@[]);
      id kid=kids[i];
      if(!seen[@"role"]) {
        kid=cuChildAt(queue[at],i);
        if(!kid) return nil;
        seen=info((__bridge AXUIElementRef)kid,0,0,@[]);
      }
      [lines addObject:cuIdentityLine(seen)];
      [queue addObject:kid];
    }
  }
  return lines;
}
static NSArray *cuWindowTitles(NSArray *windows) {
  NSMutableArray *titles=[NSMutableArray array];
  for(id w in windows) [titles addObject:attr((__bridge AXUIElementRef)w,@"AXTitle")?:@""];
  return titles;
}
static BOOL cuSameWindow(NSDictionary *snapshot, NSArray *live, NSInteger index) {
  NSArray *seen=snapshot[@"windows"], *titles=snapshot[@"window_titles"];
  if(index<0 || (NSUInteger)index>=seen.count || (NSUInteger)index>=titles.count || (NSUInteger)index>=live.count) return NO;
  return [seen[index] isEqual:live[index]] && [cuWindowTitles(@[live[index]])[0] isEqual:titles[index]];
}
static id cuRowOfTarget(NSDictionary *snapshot, NSDictionary *rebuilt, NSDictionary *target) {
#ifdef CU_TEST
  if(target[@"test_row"]) return target[@"test_row"];
#endif
  NSArray *path=[target[@"path"] isKindOfClass:NSArray.class]?target[@"path"]:nil, *rowPath=rebuilt[@"row_path"];
  if(!rowPath || path.count<=rowPath.count || ![[path subarrayWithRange:NSMakeRange(0,rowPath.count)] isEqual:rowPath]) return nil;
  AXUIElementRef app=AXUIElementCreateApplication([snapshot[@"pid"] intValue]);
  NSArray *windows=cuOrderedAXWindows(attr(app,@"AXWindows")?:@[],[snapshot[@"pid"] intValue]);
  CFRelease(app);
  if(!cuSameWindow(snapshot,windows,[target[@"windowIndex"] integerValue])) return nil;
  return cuResolvePathTarget([snapshot[@"pid"] intValue],@{@"windowIndex":target[@"windowIndex"]?:@0,@"path":rowPath});
}
static BOOL cuIsRebuiltTwin(NSDictionary *snapshot, NSDictionary *rebuilt, id retained, id el, NSDictionary *target) {
  if(!rebuilt || ![snapshot[@"complete"] boolValue]) return NO;
  if(attr((__bridge AXUIElementRef)retained,@"AXRole")) return NO;
  if([snapshot[@"elements"][@"#identifiers"] countForObject:rebuilt[@"key"]]!=1) return NO;
  NSDictionary *current=info((__bridge AXUIElementRef)el,0,0,@[]);
  if(cuIsBlankString(current[@"label"]) || ![cuIdentifierKey(current) isEqual:rebuilt[@"key"]]) return NO;
  NSArray *before=rebuilt[@"row"];
  return before.count && [before isEqual:cuRowContents(cuRowOfTarget(snapshot,rebuilt,target))];
}
static void cuValidateElementIdentity(AXUIElementRef el, NSDictionary *target) {
  NSString *ref=target[@"native_ref"];
  if(ref) {
    NSArray *parts=[ref isKindOfClass:NSString.class]?[ref componentsSeparatedByString:@":"]:@[];
    NSDictionary *snapshot=parts.count==2?cuElementSnapshots[parts[0]]:nil;
    id retained=snapshot[@"elements"][ref];
    NSDictionary *rebuilt=snapshot[@"elements"][[ref stringByAppendingString:@"#rebuilt"]];
    NSArray *live=cuProcessInstance([snapshot[@"pid"] intValue]);
    if(!retained || !live || ![live isEqual:snapshot[@"started"]] ||
       (!CFEqual((__bridge CFTypeRef)retained,el) && !cuIsRebuiltTwin(snapshot,rebuilt,retained,(__bridge id)el,target)))
      @throw [NSException exceptionWithName:@"stale" reason:@"element_stale: the observed native control or its owner changed or expired; observe again before acting" userInfo:nil];
  }
  NSDictionary *current=info(el,0,0,@[]);
  for(NSString *key in @[@"role",@"label"]) {
    id expected=target[key]?:NSNull.null, actual=current[key]?:NSNull.null;
    if(![expected isEqual:actual]) @throw [NSException exceptionWithName:@"stale" reason:[NSString stringWithFormat:@"element changed %@; observe again before acting",key] userInfo:nil];
  }
}
static BOOL cuIsPassiveWrapper(NSDictionary *row, BOOL hasChildren) {
  static NSSet *passiveActions = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    passiveActions = [NSSet setWithArray:@[@"AXShowMenu", @"AXScrollToVisible"]];
  });
  if(!cuIsPassiveWrapperMeta(row)) return NO;
  NSArray *actions = [row[@"actions"] isKindOfClass:NSArray.class] ? row[@"actions"] : nil;
  if([actions containsObject:@"AXShowAlternateUI"] || [actions containsObject:@"AXShowDefaultUI"]) return NO;
  if(hasChildren || [row[@"subrole"] isEqual:@"AXEmptyGroup"]) return YES;
  for(id act in actions) {
    if([act isKindOfClass:NSString.class] && ![passiveActions containsObject:act]) return NO;
  }
  return YES;
}
static __thread double cuSlowAppDeadline = 0;
static __thread double cuObservationDeadline = 0;
static BOOL cuWalkExpired(double deadline, NSUInteger visited) {
  double now=cuNow();
  return now>=deadline && (visited>=120 || now>=cuSlowAppDeadline);
}
// WebKit can initially expose an anonymous window-sized group with no
// AXChildren value. Poll siblings together so a permanently empty group
// cannot consume the other views' wait budget. Empty arrays are definitive.
static void cuInitialGroupChildren(NSArray *groups, double deadline) {
  double until=MIN(deadline,cuNow()+0.080);
  NSUInteger pending=groups.count;
  for(int i=0;pending && i<8 && cuNow()+0.008<until;i++) {
    cuCheckCancelled();
    usleep(8000);
    for(NSMutableDictionary *group in groups) {
      if(group[@"kids"]) continue;
      cuCheckCancelled();
      if(cuNow()>=until) return;
      id kids=attr((__bridge AXUIElementRef)group[@"el"],@"AXChildren");
      if(kids) {
        group[@"kids"]=[kids isKindOfClass:NSArray.class]?kids:@[];
        pending--;
      }
    }
  }
}
static void walk(AXUIElementRef el, NSInteger win, NSArray *path, NSInteger depth, NSInteger limit, NSInteger max, NSUInteger maxVisited, double deadline, BOOL depthIsTruncation, BOOL interactiveOnly, BOOL skipCollapsed, NSMutableArray *out, BOOL *truncated, NSMutableDictionary *refs, NSString *snapshotId, NSSet<NSNumber *> *skipChildIndices, BOOL firstLook) {
  // Breadth first keeps a long file listing from hiding its dialog buttons.
  NSMutableArray *queue=[NSMutableArray arrayWithObject:@{@"el":(__bridge id)el,@"path":path,@"depth":@(depth)}];
  NSDictionary *windowSize=nil;
  NSMutableArray *groups=nil;
  NSUInteger visited = 0, reread = 0;
  for(NSUInteger cursor=0;cursor<queue.count;cursor++) {
    if(out.count>=(NSUInteger)max || visited>=maxVisited){ *truncated=YES; break; }
    if(visited>0 && ((visited & 15)==0 || cuSlowAppDeadline>0) && cuWalkExpired(deadline,visited)){ *truncated=YES; break; }
    if((visited & 15)==0) cuCheckCancelled();
    visited++;
#ifdef CU_TEST
    if(cuTestWalkDelayUs>0) usleep(cuTestWalkDelayUs);
#endif
    NSDictionary *item=queue[cursor];
    AXUIElementRef current=(__bridge AXUIElementRef)item[@"el"];
    NSArray *currentPath=item[@"path"];
    NSInteger currentDepth=[item[@"depth"] integerValue];
    NSArray *kids=nil;
    BOOL skippedEarly=NO;
    NSMutableDictionary *row=cuInfoEx(current,(NSInteger)out.count,win,currentPath,interactiveOnly,skipCollapsed,&kids,&skippedEarly);
    BOOL wasRebuilt=NO;
    if(!row[@"role"] && item[@"parent"] && reread<64) {
      reread++;
      wasRebuilt=YES;
      NSArray *fresh=attr((__bridge AXUIElementRef)item[@"parent"],@"AXChildren");
      NSUInteger at=[currentPath.lastObject unsignedIntegerValue];
      if([fresh isKindOfClass:NSArray.class] && at<fresh.count && ![fresh[at] isEqual:(__bridge id)current]) {
        NSMutableDictionary *again=[item mutableCopy];
        again[@"el"]=fresh[at];
        item=again;
        current=(__bridge AXUIElementRef)item[@"el"];
        kids=nil; skippedEarly=NO;
        row=cuInfoEx(current,(NSInteger)out.count,win,currentPath,interactiveOnly,skipCollapsed,&kids,&skippedEarly);
      }
    }
    if(firstLook && !currentPath.count && [row[@"role"] isEqual:@"AXWindow"]) windowSize=row[@"size"];
    if(windowSize && currentPath.count==1 && !kids && [row[@"role"] isEqual:@"AXGroup"] &&
       !row[@"subrole"] && !row[@"identifier"] && ![row[@"actions"] count] && cuIsPassiveWrapperMeta(row) &&
       [row[@"size"][@"w"] doubleValue]>1 && [row[@"size"][@"w"] isEqual:windowSize[@"w"]] &&
       [row[@"size"][@"h"] doubleValue]>=[windowSize[@"h"] doubleValue]*0.5) {
      if(!groups) groups=[NSMutableArray array];
      [groups addObject:[@{@"el":(__bridge id)current,@"path":currentPath,@"slot":@(queue.count)} mutableCopy]];
    }
    BOOL skipEmit = skippedEarly || (interactiveOnly && cuIsPassiveWrapper(row, kids.count > 0)) || (skipCollapsed && cuIsCollapsedNode(row));
    NSMutableDictionary *holder=[row[@"role"] isEqual:@"AXRow"] && !skipEmit?row:item[@"holder"];
    if(skipEmit && skipCollapsed && holder && !holder[@"hidden_text"] && cuIsCollapsedNode(row) && !cuIsBlankString(row[@"label"]) && ![row[@"role"] isEqual:@"AXSecureTextField"] && ![row[@"subrole"] isEqual:@"AXSecureTextField"]) {
      NSString *hidden=row[@"label"];
      holder[@"hidden_text"]=hidden.length>80?[hidden substringToIndex:80]:hidden;
    }
    if(item[@"rowContents"]) [item[@"rowContents"] addObject:cuIdentityLine(row)];
    NSMutableArray *rowContents=[row[@"role"] isEqual:@"AXRow"]?[NSMutableArray arrayWithObject:cuIdentityLine(row)]:item[@"rowContents"];
    if(refs && !cuIsBlankString(row[@"identifier"])) {
      if(!refs[@"#identifiers"]) refs[@"#identifiers"]=[NSCountedSet set];
      [refs[@"#identifiers"] addObject:cuIdentifierKey(row)];
    }
    if(!skipEmit) {
      if(refs) {
        NSString *ref=[NSString stringWithFormat:@"%@:%lu",snapshotId,(unsigned long)out.count];
        refs[ref]=(__bridge id)current;
        row[@"native_ref"]=ref;
        if(wasRebuilt && item[@"rowContents"] && !cuIsBlankString(row[@"identifier"]) && !cuIsBlankString(row[@"label"]))
          refs[@"#any_rebuilt"]=@YES, refs[[ref stringByAppendingString:@"#rebuilt"]]=@{@"key":cuIdentifierKey(row),@"row":item[@"rowContents"],@"row_path":item[@"rowPath"]};
      }
      [out addObject:row];
    }
    if(currentDepth>=limit){ if(kids.count && depthIsTruncation) *truncated=YES; continue; }
    for(NSUInteger i=0;i<kids.count;i++) {
      if(currentDepth==depth && skipChildIndices.count && [skipChildIndices containsObject:@(i)]) continue;
      if(queue.count-cursor>=maxVisited){ *truncated=YES; break; }
      NSMutableDictionary *next=[@{@"el":kids[i],@"path":[currentPath arrayByAddingObject:@(i)],@"depth":@(currentDepth+1),@"parent":(__bridge id)current} mutableCopy];
      if(holder) next[@"holder"]=holder;
      if(rowContents) {
        next[@"rowContents"]=rowContents;
        next[@"rowPath"]=[row[@"role"] isEqual:@"AXRow"]?currentPath:item[@"rowPath"];
      }
      [queue addObject:next];
    }
    // At the end of the first level, fill the original breadth-first slots.
    // The parent was already visited. Only its newly published children enter
    // the queue, with the same paths and references as a synchronous walk.
    if(groups && (cursor+1==queue.count || [queue[cursor+1][@"depth"] integerValue]>1)) {
      cuInitialGroupChildren(groups,deadline);
      NSUInteger added=0;
      for(NSDictionary *group in groups) {
        NSArray *children=group[@"kids"];
        for(NSUInteger i=0;i<children.count;i++) {
          if(queue.count-cursor>=maxVisited){ *truncated=YES; break; }
          NSDictionary *child=@{@"el":children[i],@"path":[group[@"path"] arrayByAddingObject:@(i)],@"depth":@2,@"parent":group[@"el"]};
          [queue insertObject:child atIndex:[group[@"slot"] unsignedIntegerValue]+added++];
        }
      }
      groups=nil;
    }
  }
}
static BOOL cuCaptureMatch(NSDictionary *w, pid_t pid, CGRect preferred, uint32_t exactWindow, CGRect *out) {
  if(pid<=0 || ![w isKindOfClass:NSDictionary.class]) return NO;
  uint32_t wid=[w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
  if(!wid || (exactWindow && wid!=exactWindow) || [w[(__bridge NSString *)kCGWindowOwnerPID] intValue]!=pid) return NO;
  NSNumber *layer=w[(__bridge NSString *)kCGWindowLayer];
  if(![layer isEqual:@0]) {
    if(!exactWindow || ![layer isEqual:@(NSFloatingWindowLevel)]) return NO;
    if([w[(__bridge NSString *)kCGWindowSharingState] isEqual:@(kCGWindowSharingNone)]) return NO;
  }
  NSDictionary *bounds=w[(__bridge NSString *)kCGWindowBounds];
  CGRect b;
  if(![bounds isKindOfClass:NSDictionary.class] || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds,&b)
     || b.size.width<1 || b.size.height<1 || !cuRectsMatchTolerance(b,preferred,2) || cuHasSharingIndicatorShape(w)) return NO;
  if(out) *out=b;
  return YES;
}

static NSDictionary *cuListedWindowInfo(id window, uint32_t wid) {
#ifdef CU_TEST
  if([window isKindOfClass:NSDictionary.class]) return window[@"cg_info"];
#endif
  return cuWindowDictByID(wid);
}

static NSDictionary *cuLaunchWindow(NSDictionary *byWid, id selected, pid_t pid, uint32_t wid, CGRect frame) {
  if(!selected || !wid) return nil;
  NSDictionary *match = byWid[@(wid)];
  if(!match || [match[@"pid"] intValue] != pid) return nil;
  if([match[@"layer"] isEqual:@0]) return match;
  if(![match[@"layer"] isEqual:@(NSFloatingWindowLevel)]) return nil;
  NSDictionary *info = cuListedWindowInfo(selected,wid);
  if(![info[(__bridge NSString *)kCGWindowLayer] isEqual:match[@"layer"]]) return nil;
  return cuCaptureMatch(info,pid,frame,wid,NULL) ? match : nil;
}

static NSArray *observeElements(AXUIElementRef app, NSArray *ws, NSDictionary *args, BOOL listWindows, BOOL *truncated) {
  NSMutableArray *out=[NSMutableArray array];
  NSMutableDictionary *refs=listWindows?nil:[NSMutableDictionary dictionary];
  pid_t obsPid=0;
  BOOL isFakeApp=NO;
#ifdef CU_TEST
  if([(__bridge id)app isKindOfClass:NSDictionary.class]) {
    isFakeApp=YES;
    refs=nil;
    id fakePid=((__bridge NSDictionary *)app)[@"pid"];
    if([fakePid isKindOfClass:NSNumber.class]) obsPid=[fakePid intValue];
  }
#endif
  if(!isFakeApp && app) {
    AXUIElementSetMessagingTimeout(app, 1.5f);
    AXUIElementGetPid(app,&obsPid);
  }
  NSString *snapshotId=refs?NSUUID.UUID.UUIDString:nil;
  BOOL full=[args[@"detail"] isEqual:@"full"];
  BOOL interactiveOnly=[args[@"interactive"] boolValue];
  BOOL hasRoot = !listWindows && [args[@"root_window_index"] isKindOfClass:NSNumber.class] && [args[@"root_path"] isKindOfClass:NSArray.class];
  BOOL hasFilter = (args[@"query"] != nil && args[@"query"] != NSNull.null) || (args[@"role"] != nil && args[@"role"] != NSNull.null);
  BOOL includeHidden = [args[@"include_hidden"] boolValue];
  BOOL skipCollapsed = interactiveOnly && !includeHidden && !full;
  NSInteger limit=16, max=300;
  NSUInteger maxVisited=300;
  double timeoutSec=1.5;
  if(full) {
    limit=36; max=1500; maxVisited=3000; timeoutSec=3.0;
  } else if(hasFilter) {
    limit=36; max=1600; maxVisited=6000; timeoutSec=2.5;
  } else if(interactiveOnly) {
    limit=28; max=500; maxVisited=2400; timeoutSec=2.0;
  } else if(hasRoot) {
    limit=28; max=500; maxVisited=1000; timeoutSec=2.0;
  }
  if([args[@"max_elements"] isKindOfClass:NSNumber.class]) {
    max=MIN(2000, MAX(1, [args[@"max_elements"] integerValue]));
    if(maxVisited < (NSUInteger)max) maxVisited = (NSUInteger)max;
  }
  if([args[@"max_depth"] isKindOfClass:NSNumber.class]) {
    limit=MIN(40, MAX(1, [args[@"max_depth"] integerValue]));
  }
  if([args[@"timeout_ms"] isKindOfClass:NSNumber.class]) {
    timeoutSec=MIN(10.0, MAX(0.2, [args[@"timeout_ms"] doubleValue] / 1000.0));
  }
  double walkStarted = cuNow(), deadline = walkStarted + timeoutSec;
  cuSlowAppDeadline = 0;
  if(!listWindows && !args[@"window_id"] && !hasRoot) {
    // Open popup menus remain useful. Hidden menu-bar descendants belong in
    // the full view; summary reserves their budget for the app's actual UI.
    NSInteger menuMax=MAX(1, max/4);
    NSUInteger menuVisited=MAX((NSUInteger)menuMax, maxVisited/4);
    NSArray *children=attr(app,@"AXChildren");
    for(NSUInteger i=0;i<children.count;i++) {
      if(cuNow()>=deadline){ *truncated=YES; break; }
      NSString *role=attr((__bridge AXUIElementRef)children[i],@"AXRole");
      if([role isEqual:@"AXMenu"]) walk((__bridge AXUIElementRef)children[i],-2,@[@(i)],0,limit,MAX(1,menuMax/2),MAX((NSUInteger)1,menuVisited/2),deadline,YES,interactiveOnly,skipCollapsed,out,truncated,refs,snapshotId,nil,NO);
    }
    id menu=attr(app,@"AXMenuBar");
    double menuDeadline = MIN(deadline, cuNow() + timeoutSec * 0.3);
    if(menu && cuNow()<deadline) walk((__bridge AXUIElementRef)menu,-1,@[],0,full?limit:1,menuMax,menuVisited,menuDeadline,full,interactiveOnly,skipCollapsed,out,truncated,refs,snapshotId,nil,NO);
  }
  if(!listWindows && ![args[@"timeout_ms"] isKindOfClass:NSNumber.class]) cuSlowAppDeadline = MAX(deadline, cuObservationDeadline>0 ? MIN(walkStarted + 6.0, cuObservationDeadline) : walkStarted + 6.0);
  NSUInteger menuRows=out.count;
  NSInteger selectedWinIndex=NSNotFound;
  if(args[@"window_id"]) selectedWinIndex=cuResolveWindowIndex(ws,obsPid,args[@"window_id"]);
  if(hasRoot) {
    NSInteger rwi=[args[@"root_window_index"] integerValue];
    NSArray *rpath=args[@"root_path"];
    id rootEl = rwi==-1 ? attr(app,@"AXMenuBar") : rwi==-2 ? (__bridge id)app : (rwi>=0 && (NSUInteger)rwi<ws.count ? ws[rwi] : nil);
    for(id step in rpath) {
      if(![step isKindOfClass:NSNumber.class] || !rootEl) { rootEl=nil; break; }
      rootEl=cuChildAt(rootEl,[step unsignedIntegerValue]);
    }
    if(rootEl) walk((__bridge AXUIElementRef)rootEl,rwi,rpath,0,limit,max,maxVisited,deadline,YES,interactiveOnly,skipCollapsed,out,truncated,refs,snapshotId,nil,NO);
  } else if(listWindows) {
    for(NSUInteger i=0;i<ws.count;i++) {
      if(args[@"window_id"] && (NSInteger)i!=selectedWinIndex) continue;
      AXUIElementRef winRef=(__bridge AXUIElementRef)ws[i];
      NSMutableDictionary *d=[info(winRef,(NSInteger)i,(NSInteger)i,@[]) mutableCopy];
      d[@"title"]=d[@"label"]?:@"";
      uint32_t cgWid=cuWindowIdForAX(ws[i],obsPid);
      BOOL isParked=cgWid>0 && cuIsWindowParkedForPid(cgWid,obsPid);
      CGRect wf=CGRectZero;
      BOOL hasFrame=cuFrame(winRef,&wf);
      id minVal=attr(winRef,@"AXMinimized");
      BOOL isMin=[minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
      BOOL isCap=!isMin && hasFrame && wf.size.width>=1 && wf.size.height>=1 && cgWid>0
        && !cuIsAXWindowSharingIndicator(winRef,wf,0) && cuCaptureMatch(cuListedWindowInfo(ws[i],cgWid),obsPid,wf,cgWid,NULL);
      d[@"cg_window_id"]=@(cgWid);
      d[@"parked"]=@(isParked);
      d[@"capturable"]=@(isCap);
      if(isMin) d[@"minimized"]=@YES;
      [out addObject:d];
    }
  } else {
    NSMutableArray<NSNumber *> *order=[NSMutableArray array];
    NSMutableArray *overlayOut=nil;
    NSMutableDictionary *overlayRefs=nil;
    BOOL overlayTruncated=NO;
    NSInteger primaryIdx=NSNotFound;
    NSMutableSet<NSNumber *> *primarySkipChildIndices=nil;
    if(args[@"window_id"]) {
      if(selectedWinIndex!=NSNotFound && selectedWinIndex>=0 && (NSUInteger)selectedWinIndex<ws.count) [order addObject:@(selectedWinIndex)];
    } else {
      BOOL hasStandardWindow=NO;
      for(NSUInteger i=0;i<ws.count;i++) {
        AXUIElementRef winRef=(__bridge AXUIElementRef)ws[i];
        id minVal=attr(winRef,@"AXMinimized");
        BOOL isMin=[minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
        if(!isMin && [attr(winRef,@"AXSubrole") isEqual:@"AXStandardWindow"]) { hasStandardWindow=YES; break; }
      }
      if(!cuSelectPrimaryAXWindow(app,ws,obsPid,0,&primaryIdx,NULL,NULL)) primaryIdx=NSNotFound;
      NSMutableSet<NSNumber *> *parkedSet=[NSMutableSet set];
      for(NSUInteger i=0;i<ws.count;i++) {
        uint32_t cgWid=cuWindowIdForAX(ws[i],obsPid);
        if(cgWid>0 && cuIsWindowParkedForPid(cgWid,obsPid)) [parkedSet addObject:@(i)];
      }
      NSMutableArray<NSNumber *> *overlayOrder=[NSMutableArray array];
      NSMutableSet<NSNumber *> *overlaySet=[NSMutableSet set];
      if(hasStandardWindow) {
        for(NSUInteger i=0;i<ws.count;i++) {
          if([parkedSet containsObject:@(i)] || (NSInteger)i==primaryIdx) continue;
          AXUIElementRef winRef=(__bridge AXUIElementRef)ws[i];
          id minVal=attr(winRef,@"AXMinimized");
          BOOL isMin=[minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
          if(isMin) continue;
          CGRect wf=CGRectZero;
          BOOL hasFrame=cuFrame(winRef,&wf);
          uint32_t cgWid=cuWindowIdForAX(ws[i],obsPid);
          if(cuIsAXWindowSharingIndicator(winRef,wf,cgWid)) continue;
          if(hasFrame && (wf.size.width<2.0 || wf.size.height<2.0)) continue;
          id subVal=attr(winRef,@"AXSubrole");
          NSString *subrole=[subVal isKindOfClass:NSString.class]?subVal:nil;
          if(![subrole isEqual:@"AXStandardWindow"]) {
            [overlayOrder addObject:@(i)];
            [overlaySet addObject:@(i)];
          }
        }
      }
      NSArray *primarySheets=nil;
      if(primaryIdx!=NSNotFound && primaryIdx>=0 && (NSUInteger)primaryIdx<ws.count) {
        id rawSheets=attr((__bridge AXUIElementRef)ws[primaryIdx],@"AXSheets");
        if([rawSheets isKindOfClass:NSArray.class] && [rawSheets count]>0) primarySheets=rawSheets;
      }
      NSInteger availMax=max>(NSInteger)out.count?(max-(NSInteger)out.count):0;
      NSInteger overlayCap=availMax>=120?MIN((NSInteger)150,availMax/3):(availMax>=2?MAX((NSInteger)1,availMax/2):0);
      if(hasStandardWindow && overlayCap>=availMax && availMax>1) overlayCap=availMax-1;
      if((overlayOrder.count>0 || primarySheets.count>0) && overlayCap>0) {
        overlayOut=[NSMutableArray array];
        overlayRefs=refs?[NSMutableDictionary dictionary]:nil;
        NSUInteger overlayVisited=MAX((NSUInteger)overlayCap*4,maxVisited/3);
        if(primarySheets.count>0) {
          primarySkipChildIndices=[NSMutableSet set];
          NSArray *winKids=attr((__bridge AXUIElementRef)ws[primaryIdx],@"AXChildren")?:@[];
          for(id sheet in primarySheets) {
            if(cuWalkExpired(deadline,overlayOut.count)){ overlayTruncated=YES; break; }
            NSUInteger sheetChildIdx=NSNotFound;
            for(NSUInteger ci=0;ci<winKids.count;ci++) {
              if(CFEqual((__bridge CFTypeRef)winKids[ci],(__bridge CFTypeRef)sheet)) { sheetChildIdx=ci; break; }
            }
            NSArray *sheetPath=sheetChildIdx!=NSNotFound?@[@(sheetChildIdx)]:@[];
            if(sheetChildIdx!=NSNotFound) [primarySkipChildIndices addObject:@(sheetChildIdx)];
            walk((__bridge AXUIElementRef)sheet,primaryIdx,sheetPath,sheetChildIdx!=NSNotFound?1:0,limit,overlayCap,overlayVisited,deadline,YES,interactiveOnly,skipCollapsed,overlayOut,&overlayTruncated,overlayRefs,snapshotId,nil,NO);
          }
        }
        for(NSNumber *idxNum in overlayOrder) {
          if(cuWalkExpired(deadline,overlayOut.count)){ overlayTruncated=YES; break; }
          NSUInteger i=idxNum.unsignedIntegerValue;
          walk((__bridge AXUIElementRef)ws[i],(NSInteger)i,@[],0,limit,overlayCap,overlayVisited,deadline,YES,interactiveOnly,skipCollapsed,overlayOut,&overlayTruncated,overlayRefs,snapshotId,nil,NO);
        }
      }
      NSMutableSet<NSNumber *> *added=[NSMutableSet set];
      for(NSUInteger i=0;i<ws.count;i++) {
        if([parkedSet containsObject:@(i)]) { [order addObject:@(i)]; [added addObject:@(i)]; }
      }
      if(primaryIdx!=NSNotFound && ![added containsObject:@(primaryIdx)]) {
        [order addObject:@(primaryIdx)]; [added addObject:@(primaryIdx)];
      }
      for(NSUInteger i=0;i<ws.count;i++) {
        if([added containsObject:@(i)] || [overlaySet containsObject:@(i)]) continue;
        AXUIElementRef winRef=(__bridge AXUIElementRef)ws[i];
        id minVal=attr(winRef,@"AXMinimized");
        BOOL isMin=[minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
        if(!isMin && [attr(winRef,@"AXSubrole") isEqual:@"AXStandardWindow"]) { [order addObject:@(i)]; [added addObject:@(i)]; }
      }
      for(NSUInteger i=0;i<ws.count;i++) {
        if(![added containsObject:@(i)] && ![overlaySet containsObject:@(i)]) [order addObject:@(i)];
      }
    }
    BOOL firstLook=NO;
    if(!hasFilter && !args[@"timeout_ms"] && !overlayOut.count && limit>1) {
      @synchronized(cuWebAsked()) {
        NSArray<NSNumber *> *entry=cuWebAsked()[@(obsPid)];
        firstLook=entry[1].intValue==1 && walkStarted-entry[0].doubleValue<0.5;
      }
    }
    NSInteger stdMax=overlayOut.count>0?MAX((NSInteger)out.count,max-(NSInteger)overlayOut.count):max;
    for(NSNumber *idxNum in order) {
      if(cuWalkExpired(deadline,out.count-menuRows)){ *truncated=YES; break; }
      NSUInteger i=idxNum.unsignedIntegerValue;
      NSSet<NSNumber *> *skipIdx=((NSInteger)i==primaryIdx && primarySkipChildIndices.count)?primarySkipChildIndices:nil;
      walk((__bridge AXUIElementRef)ws[i],(NSInteger)i,@[],0,limit,stdMax,maxVisited,deadline,YES,interactiveOnly,skipCollapsed,out,truncated,refs,snapshotId,skipIdx,firstLook && [idxNum isEqual:order.firstObject]);
    }
    if(overlayOut.count>0) {
      for(NSMutableDictionary *row in overlayOut) {
        NSInteger newIdx=(NSInteger)out.count;
        NSString *oldRef=row[@"native_ref"];
        row[@"index"]=@(newIdx);
        if(refs && oldRef && overlayRefs[oldRef]) {
          NSString *newRef=[NSString stringWithFormat:@"%@:%lu",snapshotId,(unsigned long)newIdx];
          refs[newRef]=overlayRefs[oldRef];
          row[@"native_ref"]=newRef;
        }
        [out addObject:row];
      }
    }
    if(overlayTruncated) *truncated=YES;
  }
  if(refs) {
    pid_t pid=0;
    AXUIElementGetPid(app,&pid);
    NSArray *started=cuProcessInstance(pid);
    if(!started)
      @throw [NSException exceptionWithName:@"stale" reason:@"element_stale: the observed application's process identity is unavailable; observe again" userInfo:nil];
    if(!cuElementSnapshots) { cuElementSnapshots=[NSMutableDictionary dictionary]; cuElementSnapshotOrder=[NSMutableArray array]; }
    cuElementSnapshots[snapshotId]=@{@"elements":refs,@"pid":@(pid),@"started":started,@"complete":@(!*truncated),
      @"windows":refs[@"#any_rebuilt"]?ws:@[],@"window_titles":refs[@"#any_rebuilt"]?cuWindowTitles(ws):@[]};
    [cuElementSnapshotOrder addObject:snapshotId];
    while(cuElementSnapshotOrder.count>24) { [cuElementSnapshots removeObjectForKey:cuElementSnapshotOrder[0]]; [cuElementSnapshotOrder removeObjectAtIndex:0]; }
  }
  return out;
}
/**
 * An AXWebArea whose recorded path produced no descendants is a page the walk
 * could not see into — typically Chromium still assembling its accessibility
 * subtree right after AXEnhancedUserInterface was set. Worth one re-observe
 * after a short settle rather than reporting an empty page.
 */
static BOOL hasOrphanWebArea(NSArray *out) {
  for(NSDictionary *d in out) {
    if(![d[@"role"] isEqual:@"AXWebArea"]) continue;
    NSArray *p=d[@"path"]; NSInteger w=[d[@"windowIndex"] integerValue];
    BOOL kids=NO;
    for(NSDictionary *e in out) {
      if(e==d || [e[@"windowIndex"] integerValue]!=w) continue;
      NSArray *q=e[@"path"];
      if(q.count<=p.count) continue;
      BOOL prefix=YES;
      for(NSUInteger i=0;i<p.count;i++) if(![q[i] isEqual:p[i]]) { prefix=NO; break; }
      if(prefix) { kids=YES; break; }
    }
    if(!kids) return YES;
  }
  return NO;
}
static BOOL cuMayHaveWebArea(NSArray *windows) {
  NSMutableArray *queue=[NSMutableArray arrayWithArray:windows?:@[]];
  double until=NSProcessInfo.processInfo.systemUptime+1.0;
  for(NSUInteger i=0;i<queue.count;i++) {
    if(i>=2000 || NSProcessInfo.processInfo.systemUptime>=until) return YES;
    cuCheckCancelled();
    AXUIElementRef node=(__bridge AXUIElementRef)queue[i];
    if([attr(node,@"AXRole") isEqual:@"AXWebArea"]) return YES;
    NSArray *kids=attr(node,@"AXChildren");
    if([kids isKindOfClass:NSArray.class]) [queue addObjectsFromArray:kids];
  }
  return NO;
}
/**
 * Wait for a Chromium-family app to publish its page after axPrepare asked for
 * it. Returns NO when the app has windows but no page; the caller says so.
 */
static BOOL cuAwaitWebContent(AXUIElementRef app, NSRunningApplication *a, NSArray **windows, double limit) {
  pid_t pid=a.processIdentifier;
  @try { if(![cuPointerToolkit(a)[@"chromium"] boolValue]) return YES; }
  @catch(NSException *error) { return YES; }
  double asked=0;
  @synchronized(cuWebAsked()) { NSArray<NSNumber *> *entry=cuWebAsked()[@(pid)]; if(entry[1].intValue<=cuWebAskWaits) asked=entry[0].doubleValue; }
  double until=MIN(asked+cuWebAskInterval,NSProcessInfo.processInfo.systemUptime+limit);
  while(YES) {
    if(!(*windows).count || cuMayHaveWebArea(*windows)) return YES;
    if(NSProcessInfo.processInfo.systemUptime>=until) return NO;
    usleep(150000);
    cuCheckCancelled();
    *windows=cuOrderedAXWindows(attr(app,@"AXWindows")?:*windows,pid);
  }
}
static BOOL cuFrame(AXUIElementRef el, CGRect *out) {
  NSDictionary *p=geometry(attr(el,@"AXPosition"),NO), *z=geometry(attr(el,@"AXSize"),YES);
  if(!p || !z) return NO;
  *out=CGRectMake([p[@"x"] doubleValue],[p[@"y"] doubleValue],[z[@"w"] doubleValue],[z[@"h"] doubleValue]);
  return YES;
}
static AXError cuSetWindowGeometry(AXUIElementRef win, NSString *name, AXValueRef value) {
#ifdef CU_TEST
  // A fake window records each write with the app's enhanced-UI state at that
  // moment, then stores the value so cuFrame reads it back.
  if([(__bridge id)win isKindOfClass:NSMutableDictionary.class]) {
    NSMutableDictionary *fake=(__bridge NSMutableDictionary *)win, *app=fake[@"app"];
    [app[@"writes"] addObject:[NSString stringWithFormat:@"%@(AXEnhancedUserInterface=%d)",name,[app[@"AXEnhancedUserInterface"] boolValue]]];
    if([fake[@"refuse"] boolValue]) return kAXErrorCannotComplete;
    fake[name]=(__bridge id)value;
    return kAXErrorSuccess;
  }
#endif
  return AXUIElementSetAttributeValue(win,(__bridge CFStringRef)name,value);
}
/**
 * Write a window's frame and read back what the app actually applied. The
 * writes and the readback run with AXEnhancedUserInterface off (see
 * cuWithoutEnhancedUI); pe/se report the position and size write errors.
 * Throws when the app refuses both.
 */
static CGRect cuWriteWindowFrame(AXUIElementRef app, AXUIElementRef win, CGRect target, CGRect before, AXError *outPe, AXError *outSe) {
  double fx=target.origin.x, fy=target.origin.y, fw=target.size.width, fh=target.size.height;
  CGPoint p=target.origin; CGSize z=target.size;
  __block AXError pe=kAXErrorFailure, se=kAXErrorFailure;
  __block CGRect after=before;
  @try {
    cuWithoutEnhancedUI(app,^{
      AXValueRef pos=AXValueCreate(kAXValueCGPointType,&p), size=AXValueCreate(kAXValueCGSizeType,&z);
      @try {
        pe=cuSetWindowGeometry(win,@"AXPosition",pos);
        se=cuSetWindowGeometry(win,@"AXSize",size);
        // Some apps re-anchor a window's origin when its size changes; re-assert
        // the position once after the size has had a run-loop turn to settle.
        if(pe==kAXErrorSuccess) {
          [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
          AXError pe2=cuSetWindowGeometry(win,@"AXPosition",pos);
          if(pe2!=kAXErrorSuccess) pe=pe2;
        }
      } @finally { if(pos) CFRelease(pos); if(size) CFRelease(size); }
      if(pe!=kAXErrorSuccess && se!=kAXErrorSuccess)
        @throw [NSException exceptionWithName:@"window" reason:@"the app refused the window frame change (it may be fullscreen, tiled or non-resizable)" userInfo:nil];
      // Apps apply frame changes over a few run-loop turns; verify by reading the
      // window's own geometry back, not by trusting the set call. The readback
      // stays inside the enhanced-UI-off window so no animation is in flight
      // when the attribute is restored.
      for(int i=0;i<40;i++) {
        cuCheckCancelled();
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        cuFrame(win,&after);
        if(fabs(after.origin.x-fx)<1 && fabs(after.origin.y-fy)<1 && fabs(after.size.width-fw)<1 && fabs(after.size.height-fh)<1) break;
      }
    });
  } @finally {
    if(outPe) *outPe=pe;
    if(outSe) *outSe=se;
  }
  return after;
}
/**
 * The CGWindow that should receive input for an element. An AXSheet ancestor
 * is preferred over the app AXWindow: a hosted panel (openAndSavePanelService)
 * is bridged into the client's tree as a sheet but is its own real window,
 * owned by the service. The window lookup prefers the client pid, then a
 * co-located XPC-service window — the service's window is the one whose
 * handlers actually consume events. outRole names the resolved ancestor.
 */
static BOOL cuElementWindow(id element, pid_t preferPid, uint32_t *outWin, pid_t *outOwner, NSString **outRole) {
  id sheet = nil, win = nil;
  id node = element;
  for(int depth = 0; node && depth < 64; depth++) {
    NSString *r = attr((__bridge AXUIElementRef)node, @"AXRole");
    if([r isEqual:@"AXSheet"] && !sheet) sheet = node;
    else if([r isEqual:@"AXWindow"]) { win = node; break; }
    else if([r isEqual:@"AXApplication"]) break;
    id parent = attr((__bridge AXUIElementRef)node, @"AXParent");
    if(!parent || CFEqual((__bridge CFTypeRef)parent, (__bridge CFTypeRef)node)) break;
    node = parent;
  }
  for(id cand in @[sheet ?: [NSNull null], win ?: [NSNull null]]) {
    if(cand == [NSNull null]) continue;
    CGRect f;
    if(!cuFrame((__bridge AXUIElementRef)cand, &f)) continue;
    uint32_t w = 0; pid_t o = 0;
    BOOL nativeWindow=cand==win && !sheet;
#ifdef CU_TEST
    if([cand isKindOfClass:NSDictionary.class]) nativeWindow=NO;
#endif
    if(nativeWindow) {
      AXError status=cuAXWindowNumber((__bridge AXUIElementRef)cand,&w);
      if(status==kAXErrorSuccess) {
        CGRect actual;
        if(!w || !cuWindowInfoForNumber(w,&actual,&o) || o!=preferPid || fabs(actual.origin.x-f.origin.x)>2 || fabs(actual.origin.y-f.origin.y)>2 || fabs(actual.size.width-f.size.width)>2 || fabs(actual.size.height-f.size.height)>2) continue;
        *outWin=w;
        if(outOwner) *outOwner=o;
        if(outRole) *outRole=@"AXWindow";
        return YES;
      }
      if(status!=kAXErrorAttributeUnsupported && status!=kAXErrorNoValue && status!=kAXErrorIllegalArgument) continue;
    }
    if(cuWindowNumberForFrame(preferPid, f, &w)) {
      o = preferPid;
      uint32_t fw = 0; pid_t fo = 0;
      if(cuHostedWindowAtSameFrame(preferPid, f, &fw, &fo)) { w = fw; o = fo; }
    } else if(!cuHostedWindowAtSameFrame(preferPid, f, &w, &o)) continue;
    *outWin = w;
    if(outOwner) *outOwner = o;
    if(outRole) *outRole = attr((__bridge AXUIElementRef)cand, @"AXRole");
    return YES;
  }
  return NO;
}
#import "darwin-container.h"
static NSDictionary *capturableWindow(NSArray *windows, pid_t pid, NSString *name, CGRect preferred, uint32_t exactWindow) {
  NSDictionary *matched=nil;
  for(NSDictionary *w in windows) {
    CGRect b;
    if(!cuCaptureMatch(w,pid,preferred,exactWindow,&b)) continue;
    if(matched) @throw [NSException exceptionWithName:@"window" reason:@"the selected window is ambiguous; observe the app windows again" userInfo:nil];
    matched=@{@"window_id":w[(__bridge NSString *)kCGWindowNumber],@"name":name?:@"App",@"points":@{@"x":@(b.origin.x),@"y":@(b.origin.y),@"w":@(b.size.width),@"h":@(b.size.height)}};
  }
  if(!matched) @throw [NSException exceptionWithName:@"window" reason:@"the selected app window is not capturable; observe the app windows again" userInfo:nil];
  return matched;
}
static NSDictionary *cuMinimizedWindow(NSArray *windows, pid_t pid, NSString *name, CGRect frame) {
  NSArray *hidden=[windows filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSDictionary *w, NSDictionary *bindings) {
    return ![w[(__bridge NSString *)kCGWindowIsOnscreen] boolValue];
  }]];
  return capturableWindow(hidden,pid,name,frame,0);
}
static NSArray *cuActions(AXUIElementRef el) {
  CFArrayRef names=NULL;
#ifdef CU_TEST
  if([(__bridge id)el isKindOfClass:NSDictionary.class]) return attr(el,@"actions")?:attr(el,@"AXActions")?:@[];
#endif
  return AXUIElementCopyActionNames(el,&names)==kAXErrorSuccess?CFBridgingRelease(names):@[];
}
static BOOL cuSettable(AXUIElementRef el, NSString *name) {
#ifdef CU_TEST
  if([(__bridge id)el isKindOfClass:NSDictionary.class]) return [attr(el,@"settable") containsObject:name];
#endif
  Boolean settable=false;
  return AXUIElementIsAttributeSettable(el,(__bridge CFStringRef)name,&settable)==kAXErrorSuccess && settable;
}
static BOOL axHasWebAncestor(AXUIElementRef el);
static id cuFocusTextTarget(id element, NSDictionary *args);
static NSString *cuClickAction(AXUIElementRef el, BOOL context) {
  id enabled=attr(el,@"AXEnabled");
  if([enabled isKindOfClass:NSNumber.class] && ![enabled boolValue]) return nil;
  NSArray *actions=cuActions(el);
  if(context) return [actions containsObject:@"AXShowMenu"]?@"AXShowMenu":nil;
  NSString *role=attr(el,@"AXRole");
  // A web popup button's AXPress does not open the native menu — only a real
  // mouse event does. Reporting it unpressable routes the click through the
  // window-record path, which opens the menu the page actually shows.
  if([@[@"AXMenuButton",@"AXPopUpButton"] containsObject:role] && axHasWebAncestor(el)) return nil;
  // Pressing a text field is toolkit-dependent; focus its insertion point directly.
  if([@[@"AXTextField",@"AXTextArea",@"AXComboBox"] containsObject:role] && cuSettable(el,@"AXFocused")) return @"AXFocused";
  if([actions containsObject:@"AXPress"]) return @"AXPress";
  if([role isEqual:@"AXMenuItem"] && [actions containsObject:@"AXPick"]) return @"AXPick";
  if([@[@"AXRow",@"AXCell"] containsObject:role] && cuSettable(el,@"AXSelected")) return @"AXSelected";
  // Focusing is the missing middle between "not pressable" and a real click,
  // but only for explicit text-entry roles. Anything else — a span, a group,
  // Chromium's page-content container, Qt composers — is better served by the
  // window-record click the caller falls back to: focusing a container is not
  // a click, and reporting one would swallow the press.
  if(cuSettable(el,@"AXFocused") && [@[@"AXTextField",@"AXTextArea",@"AXComboBox",@"AXSearchField",@"AXSecureTextField"] containsObject:role]) return @"AXFocused";
  return nil;
}
static BOOL cuIsPassiveHitTestContainer(AXUIElementRef el) {
  NSString *role=attr(el,@"AXRole");
  if(!role) return NO;
  static NSSet *alwaysContainers=nil;
  static dispatch_once_t once;
  dispatch_once(&once,^{
    alwaysContainers=[NSSet setWithArray:@[
      @"AXWindow",@"AXApplication",@"AXScrollArea",@"AXSplitGroup",@"AXWebArea",
      @"AXLayoutArea",@"AXSheet",@"AXDialog",@"AXDrawer",@"AXBrowser",
      @"AXOutline",@"AXTable",@"AXList",@"AXToolbar",@"AXTabGroup"
    ]];
  });
  if([alwaysContainers containsObject:role]) return YES;
  if([role isEqual:@"AXGroup"] || [role isEqual:@"AXGenericElement"] || [role isEqual:@"AXUnknown"]) {
    NSArray *kids=attr(el,@"AXChildren");
    if([kids isKindOfClass:NSArray.class] && kids.count>0) return YES;
    NSDictionary *sz=geometry(attr(el,@"AXSize"),YES);
    if(sz) {
      double w=[sz[@"w"] doubleValue], h=[sz[@"h"] doubleValue];
      if((w>400.0 && h>200.0) || (w*h>40000.0)) return YES;
    }
    if(cuIsBlankString(attr(el,@"AXTitle")) && cuIsBlankString(attr(el,@"AXDescription"))) return YES;
  }
  return NO;
}
static NSString *cuHitTestClickAction(AXUIElementRef el, BOOL context) {
  if(!context && cuIsPassiveHitTestContainer(el)) return nil;
  return cuClickAction(el,context);
}
static BOOL cuMenuOpenForApp(pid_t pid);
static void cuHoldMenuForPid(pid_t pid);
static BOOL cuNoCaret(CFIndex location) { return location<0 || location==NSNotFound; }
static NSNumber *cuPlaceCaret(AXUIElementRef el, NSDictionary *args) {
  if(![args[@"x"] isKindOfClass:NSNumber.class] || ![args[@"y"] isKindOfClass:NSNumber.class] || !cuSettable(el,@"AXSelectedTextRange")) return nil;
  CGPoint point=CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]);
  AXValueRef where=AXValueCreate(kAXValueCGPointType,&point); CFTypeRef found=NULL;
  AXError e=AXUIElementCopyParameterizedAttributeValue(el,kAXRangeForPositionParameterizedAttribute,where,&found);
  CFRelease(where);
  CFRange hit;
  if(e!=kAXErrorSuccess || !found || CFGetTypeID(found)!=AXValueGetTypeID() || !AXValueGetValue(found,kAXValueCFRangeType,&hit)) { if(found) CFRelease(found); return nil; }
  if(cuNoCaret(hit.location)) { CFRelease(found); return nil; }
  CFIndex caret=hit.location;
  if(hit.length>0) {
    CFTypeRef text=NULL, box=NULL; CGRect bounds;
    BOOL newline=AXUIElementCopyParameterizedAttributeValue(el,kAXStringForRangeParameterizedAttribute,found,&text)==kAXErrorSuccess && text
      && CFGetTypeID(text)==CFStringGetTypeID() && [(__bridge NSString *)text rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location!=NSNotFound;
    if(!newline && AXUIElementCopyParameterizedAttributeValue(el,kAXBoundsForRangeParameterizedAttribute,found,&box)==kAXErrorSuccess && box
       && CFGetTypeID(box)==AXValueGetTypeID() && AXValueGetValue(box,kAXValueCGRectType,&bounds) && point.x>CGRectGetMidX(bounds)) caret=hit.location+hit.length;
    if(text) CFRelease(text);
    if(box) CFRelease(box);
  }
  CFRelease(found);
  CFRange target=CFRangeMake(caret,0); AXValueRef range=AXValueCreate(kAXValueCFRangeType,&target);
  e=AXUIElementSetAttributeValue(el,kAXSelectedTextRangeAttribute,range); CFRelease(range);
  if(e!=kAXErrorSuccess) return nil;
  id now=attr(el,@"AXSelectedTextRange"); CFRange read;
  if(!now || CFGetTypeID((__bridge CFTypeRef)now)!=AXValueGetTypeID() || !AXValueGetValue((__bridge AXValueRef)now,kAXValueCFRangeType,&read) || read.location!=caret || read.length!=0) return nil;
  return @(caret);
}
static NSDictionary *cuClick(AXUIElementRef el, BOOL context, NSDictionary *args) {
  // A control whose rendered frame is empty is one a user could not click:
  // virtualized lists and collapsed regions vend elements that do not exist on
  // screen. Pressing one either does nothing or toggles a row the caller
  // cannot see. Refuse with the recovery spelled out.
  NSDictionary *sz=geometry(attr(el,@"AXSize"),YES);
  if(sz && ([sz[@"w"] doubleValue]<=0 || [sz[@"h"] doubleValue]<=0))
    @throw [NSException exceptionWithName:@"degenerate_frame" reason:@"target element has a degenerate frame (zero size); it is hidden or collapsed in a virtualized container — scroll it into view and observe again before clicking" userInfo:nil];
  NSString *action=cuClickAction(el,context);
  if(!action) @throw [NSException exceptionWithName:@"background_action_unavailable" reason:@"this control has no supported accessibility click; observe its advertised actions or use a separate computer" userInfo:nil];
  // A menu opened in a background app takes the person's key focus, so a
  // press that opens one waits for a gap in their typing first.
  NSString *role=attr(el,@"AXRole");
  BOOL isWebPopup=[@[@"AXPopUpButton",@"AXMenuButton"] containsObject:role] && axHasWebAncestor(el);
  BOOL opensMenu=[action isEqual:@"AXShowMenu"] || ([@[@"AXPopUpButton",@"AXMenuButton"] containsObject:role] && !isWebPopup);
  double yieldMs=opensMenu && args ? cuYieldToUser(args) : 0;
  cuCheckCancelled();
  BOOL attribute=[action isEqual:@"AXFocused"] || [action isEqual:@"AXSelected"];
  BOOL focus=[action isEqual:@"AXFocused"];
  AXError error=focus?(cuFocusTextTarget((__bridge id)el,args)?kAXErrorSuccess:kAXErrorCannotComplete):attribute?AXUIElementSetAttributeValue(el,(__bridge CFStringRef)action,kCFBooleanTrue):AXUIElementPerformAction(el,(__bridge CFStringRef)action);
  if(focus && error!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: the control did not acquire text focus; observe its editable child or use keyboard navigation. No text or key was sent." userInfo:nil];
  if(error!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"accessibility %@ failed: %d; no pointer fallback was sent",action,error] userInfo:nil];
  NSMutableDictionary *receipt=[@{@"action_sent":@YES,@"strategy":@"a11y",@"action":action,@"pointer_moved":@NO,
           @"verified":(focus || (attribute && [attr(el,action) boolValue]))?@YES:@NO} mutableCopy];
  if(yieldMs>0) receipt[@"yield_ms"]=@(round(yieldMs));
  if(focus && !context) {
    NSNumber *caret=cuPlaceCaret(el,args);
    receipt[@"caret_placed"]=caret?@YES:@NO;
    if(caret) receipt[@"caret_offset"]=caret;
  }
  pid_t pid=0;
  if(opensMenu && AXUIElementGetPid(el,&pid)==kAXErrorSuccess && pid>0) {
    BOOL open=cuMenuOpenForApp(pid);
    for(double until=NSProcessInfo.processInfo.systemUptime+0.18; !open && NSProcessInfo.processInfo.systemUptime<until;) {
      cuCheckCancelled();
      usleep(15000);
      open=cuMenuOpenForApp(pid);
    }
    if(open) { cuHoldMenuForPid(pid); receipt[@"menu_lease_held"]=@YES; receipt[@"menu_holds_key_focus"]=@YES; }
  }
  return receipt;
}
static BOOL cuScrollBarRuns(AXUIElementRef bar, BOOL horizontal) {
  id orientation=attr(bar,@"AXOrientation"); CGRect frame;
  if([@[@"AXHorizontalOrientation",@"AXVerticalOrientation"] containsObject:orientation?:@""])
    return [orientation isEqual:horizontal?@"AXHorizontalOrientation":@"AXVerticalOrientation"];
  if(!cuFrame(bar,&frame) || frame.size.width==frame.size.height) return NO;
  return horizontal==(frame.size.width>frame.size.height);
}
static id cuScrollBar(AXUIElementRef el, BOOL horizontal) {
  id enabled=attr(el,@"AXEnabled");
  if([enabled isKindOfClass:NSNumber.class] && ![enabled boolValue]) return nil;
  id bar=attr(el,horizontal?@"AXHorizontalScrollBar":@"AXVerticalScrollBar");
  if(bar) return bar;
  NSString *role=attr(el,@"AXRole");
  if([role isEqual:@"AXScrollBar"]) return cuScrollBarRuns(el,horizontal)?(__bridge id)el:nil;
  if(![role isEqual:@"AXScrollArea"]) return nil;
  id children=attr(el,@"AXChildren");
  if(![children isKindOfClass:NSArray.class]) return nil;
  NSUInteger count=[children count];
  for(NSUInteger i=0;i<count && i<64;i++) {
    id child=children[count-1-i];
    if([attr((__bridge AXUIElementRef)child,@"AXRole") isEqual:@"AXScrollBar"] && cuScrollBarRuns((__bridge AXUIElementRef)child,horizontal)) return child;
  }
  return nil;
}
static NSDictionary *cuKeyboardScroll(AXUIElementRef el, NSDictionary *args) {
  id web=(__bridge id)el,focusTarget=nil;
  BOOL editable=NO;
  for(int i=0;web && i<64;i++) {
    NSString *role=attr((__bridge AXUIElementRef)web,@"AXRole");
    if([role isEqual:@"AXWebArea"]) break;
    if([role isEqual:@"AXScrollArea"] && !focusTarget) focusTarget=web;
    if([@[@"AXTextField",@"AXTextArea",@"AXComboBox",@"AXSearchField",@"AXSecureTextField"] containsObject:role]) editable=YES;
    if([role isEqual:@"AXWindow"] || [role isEqual:@"AXApplication"]) { web=nil; break; }
    web=attr((__bridge AXUIElementRef)web,@"AXParent");
  }
  if(!web || ![attr((__bridge AXUIElementRef)web,@"AXRole") isEqual:@"AXWebArea"])
    @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:@"no accessibility scrollbar or focusable web page at this target" userInfo:nil];
  if(editable) @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:@"keyboard scroll fallback refuses text controls; it could move a caret instead of scrolling" userInfo:nil];
  focusTarget=focusTarget?:web;
  cuRequireLease(args);
  uint32_t wid=0; pid_t pid=0;
  AXUIElementGetPid(el,&pid);
  if(!cuResolveBgPointer() || !cuElementWindow(web,pid,&wid,nil,nil))
    @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:@"the web page's key window could not be resolved; no scroll key was sent" userInfo:nil];
  cuBgLease lease; NSString *why=nil;
  if(!cuBgLeaseBegin([NSRunningApplication runningApplicationWithProcessIdentifier:pid],wid,YES,args,&lease,&why))
    @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:why userInfo:nil];
  if(!cuAppKeyWindowIs(pid,wid)) @throw [NSException exceptionWithName:@"key_window_unconfirmed" reason:@"key_window_unconfirmed: no scroll key was sent" userInfo:nil];
  AXUIElementRef page=(__bridge AXUIElementRef)focusTarget;
  if(!cuSettable(page,@"AXFocused") || AXUIElementSetAttributeValue(page,kAXFocusedAttribute,kCFBooleanTrue)!=kAXErrorSuccess)
    @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:@"the web page cannot take accessibility focus; no scroll key was sent" userInfo:nil];
  usleep(40000);
  AXUIElementRef app=AXUIElementCreateApplication(pid);
  id focused=attr(app,@"AXFocusedUIElement"); CFRelease(app);
  if(!focused || !CFEqual((__bridge CFTypeRef)focused,(__bridge CFTypeRef)focusTarget))
    @throw [NSException exceptionWithName:@"background_scroll_unavailable" reason:@"the web page's focus could not be confirmed; no scroll key was sent (it might edit or select text)" userInfo:nil];
  NSString *direction=args[@"direction"];
  CGKeyCode key=[direction isEqual:@"left"]?123:[direction isEqual:@"right"]?124:[direction isEqual:@"up"]?126:125;
  NSInteger count=MAX(1,MIN(100,[args[@"amount"] integerValue]));
  for(NSInteger i=0;i<count;i++) {
    cuCheckCancelled();
    app=AXUIElementCreateApplication(pid); focused=attr(app,@"AXFocusedUIElement"); CFRelease(app);
    if(!cuAppKeyWindowIs(pid,wid) || !focused || !CFEqual((__bridge CFTypeRef)focused,(__bridge CFTypeRef)focusTarget))
      @throw [NSException exceptionWithName:@"focus" reason:@"web scroll focus changed; no further key was sent; observe before retrying" userInfo:nil];
    cuWindowChord(&lease,key,0);
  }
  return @{@"action_sent":@YES,@"strategy":@"keyboard-scroll",@"keyboard_delivery":@"process",@"pointer_moved":@NO,@"front_lease":@NO,@"verified":@NO,@"verification_required":@"observation",@"unit":@"line",@"amount":@(count),@"window":@{@"id":@(wid)}};
}
static id cuNearestScrollBar(id start, BOOL horizontal) {
  for(id cur=start;cur;) {
    AXUIElementRef node=(__bridge AXUIElementRef)cur;
    id bar=cuScrollBar(node,horizontal);
    if(bar) return bar;
    NSString *role=attr(node,@"AXRole");
    if([role isEqual:@"AXWindow"] || cuIsOverlay(role)) break;
    cur=attr(node,@"AXParent");
  }
  return nil;
}
static NSDictionary *cuScroll(AXUIElementRef el, NSDictionary *args) {
  BOOL horizontal=[@[@"left",@"right"] containsObject:args[@"direction"]];
  id bar=cuNearestScrollBar((__bridge id)el,horizontal);
  if(!bar) return cuKeyboardScroll(el,args);
  AXUIElementRef control=(__bridge AXUIElementRef)bar;
  BOOL forward=[@[@"down",@"right"] containsObject:args[@"direction"]];
  NSString *action=forward?@"AXIncrement":@"AXDecrement";
  NSInteger count=MAX(1,MIN(100,[args[@"amount"] integerValue]));
  id before=attr(control,@"AXValue");
  BOOL advertised=[cuActions(control) containsObject:action];
  // Native scrollbars commonly expose a normalized value instead of actions.
  // Report that unit explicitly: it is not a claim about a toolkit's line size.
  BOOL normalized=!advertised && [before isKindOfClass:NSNumber.class] && [before doubleValue]>=0 && [before doubleValue]<=1 && cuSettable(control,@"AXValue");
  if(!advertised && !normalized) return cuKeyboardScroll(el,args);
  BOOL ended=normalized && cuScrollAtEnd(before,forward);
  id written=nil;
  if(normalized && !ended) cuWriteScroll(control,before,forward,count,&written);
  for(NSInteger i=0;i<(advertised?count:0);i++) {
    cuCheckCancelled();
    AXError error=AXUIElementPerformAction(control,(__bridge CFStringRef)action);
    if(error!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"accessibility scroll failed: %d; no pointer fallback was sent",error] userInfo:nil];
  }
  id after=ended?before:written?:cuScrollSettled(control,before,forward,nil);
  NSMutableDictionary *receipt=[@{@"action_sent":ended?@NO:@YES,@"strategy":@"a11y",@"pointer_moved":@NO,@"action":advertised?action:@"AXValue",
           @"unit":advertised?@"accessibility_increment":@"normalized_scrollbar",@"before":before?:NSNull.null,@"after":after?:NSNull.null,@"verified":@NO} mutableCopy];
  cuReportScroll(receipt,before,after,forward);
  return receipt;
}
/**
 * Smallest pressable element whose frame contains p.
 *
 * AXUIElementCopyElementAtPosition is the first resolver, but several toolkits
 * (Chromium's browser process among them) answer it with the window rather
 * than the control the user sees, so a coordinate would silently degrade to a
 * raw event. Searching the subtree geometrically recovers the real target;
 * "smallest containing" is what picks the button instead of its group. Bounded
 * so a huge tree cannot stall an action.
 */
static void cuSearch(AXUIElementRef el, CGPoint p, int depth, int *budget, id *best, double *bestArea, NSString *operation) {
  if(depth>24 || (*budget)--<=0 || (cuSearchUntil && CFAbsoluteTimeGetCurrent()>cuSearchUntil)) return;
  CGRect frame;
  if(cuFrame(el,&frame)) {
    // Children are laid out inside their parent (and clipped when they are
    // not), so a frame that misses the point prunes the whole subtree.
    if(!CGRectContainsPoint(frame,p)) return;
    double area=frame.size.width*frame.size.height;
    BOOL suitable=[operation hasPrefix:@"scroll"]?(cuScrollBar(el,[operation isEqual:@"scroll-horizontal"])!=nil || [attr(el,@"AXRole") isEqual:@"AXWebArea"]):cuHitTestClickAction(el,[operation isEqual:@"context"])!=nil;
    if(suitable && (!*best || area<=*bestArea)) { *best=(__bridge id)el; *bestArea=area; }
  }
  for(id kid in attr(el,@"AXChildren")) cuSearch((__bridge AXUIElementRef)kid,p,depth+1,budget,best,bestArea,operation);
}
/**
 * Every key an app_ref supplies must match. Matching any one of them would let
 * {pid, bundle_id} land on a *different* process of the same bundle — the
 * user's own browser instead of the one the agent opened — and then type into
 * their window. Identity here is a conjunction, deliberately.
 */
static BOOL matchesName(NSString *have, NSString *want) {
  return have && [have caseInsensitiveCompare:want]==NSOrderedSame;
}
/**
 * Bring an application forward. -[NSRunningApplication activateWithOptions:]
 * is ignored on macOS 14+ when the caller is not itself frontmost, which a
 * background helper never is. The WindowServer's own front-process channel
 * (0x200 = raising) works from any TCC-trusted process; setting AXFrontmost
 * through the Accessibility grant is the fallback.
 */
static BOOL axActivate(pid_t pid) {
  if(cuResolveBgPointer()) {
    ProcessSerialNumber psn;
    if(cuGetPSN(pid,&psn)==0 && cuSetFront(&psn,0,0x200)==0) return YES;
  }
  AXUIElementRef app=AXUIElementCreateApplication(pid);
  AXError e=AXUIElementSetAttributeValue(app,kAXFrontmostAttribute,kCFBooleanTrue);
  CFRelease(app);
  return e==kAXErrorSuccess;
}
static NSRunningApplication *cuFrontmostApplication(void) {
#ifndef CU_TEST_WORKSPACE
  pid_t pid = cuAgentFrontPid();
  if(pid > 0) {
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if(app && !app.terminated) return app;
  }
#endif
  return NSWorkspace.sharedWorkspace.frontmostApplication;
}
static void cuActivateForForeground(NSRunningApplication *app) {
  if(!app || cuFrontmostIsPid(app.processIdentifier)) return;
  axActivate(app.processIdentifier);
  for(int i=0; i<16 && !cuFrontmostIsPid(app.processIdentifier); i++) { cuCheckCancelled(); usleep(25000); }
  if(!cuFrontmostIsPid(app.processIdentifier)) {
    [app activateWithOptions:0];
    for(int i=0; i<8 && !cuFrontmostIsPid(app.processIdentifier); i++) { cuCheckCancelled(); usleep(25000); }
  }
}
static NSString *cuInnerLabel(id root) {
  if(![@[@"AXButton",@"AXLink",@"AXMenuButton",@"AXPopUpButton"] containsObject:attr((__bridge AXUIElementRef)root,@"AXRole")?:@""]) return nil;
  NSMutableArray *queue=[NSMutableArray arrayWithObject:root], *parts=[NSMutableArray array];
  double deadline=cuNow()+1.0;
  for(NSUInteger i=0; i<queue.count && i<60 && parts.count<4 && cuNow()<deadline; i++) {
    AXUIElementRef el=(__bridge AXUIElementRef)queue[i];
    if(i>0) {
      BOOL text=[attr(el,@"AXRole") isEqual:@"AXStaticText"];
      for(NSString *name in text?@[@"AXValue",@"AXTitle",@"AXDescription"]:@[@"AXTitle",@"AXDescription"]) {
        id v=attr(el,name);
        if([v isKindOfClass:NSString.class] && [v length]) { [parts addObject:v]; break; }
      }
    }
    NSArray *kids=attr(el,@"AXChildren");
    if([kids isKindOfClass:NSArray.class]) [queue addObjectsFromArray:kids];
  }
  return parts.count?[parts componentsJoinedByString:@" · "]:nil;
}
static BOOL cuHasExited(NSRunningApplication *app, pid_t pid) {
  return app.isTerminated || (kill(pid,0)!=0 && errno==ESRCH);
}
static NSRunningApplication *resolve(NSDictionary *ref) {
  // Only omission selects the frontmost app. An explicit but malformed
  // identity must never redirect observation or input to the user's app.
  if(!ref) return cuFrontmostApplication();
  if(![ref isKindOfClass:NSDictionary.class] || !ref.count) return nil;
  for(id key in ref) {
    id value=ref[key];
    if([key isEqual:@"pid"]) {
      if(![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()
         || [value doubleValue]<=0 || [value doubleValue]>INT_MAX || [value doubleValue]!=[value intValue]) return nil;
    } else if([key isEqual:@"name"] || [key isEqual:@"bundle_id"]) {
      if(![value isKindOfClass:NSString.class] || ![value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) return nil;
    } else return nil;
  }
  NSString *bundle=ref[@"bundle_id"], *name=ref[@"name"];
  // A name or bundle shared by several running processes (two instances of
  // one browser, a helper and its app) must not resolve to whichever happens
  // to be listed first: that sends observation and input to the wrong window.
  // Refuse like kill_app does; the observed pid disambiguates.
  NSMutableArray<NSRunningApplication *> *hits=[NSMutableArray array];
  for(NSRunningApplication *a in NSWorkspace.sharedWorkspace.runningApplications) {
    if(cuHasExited(a,a.processIdentifier)) continue;
    if(ref[@"pid"] && a.processIdentifier!=[ref[@"pid"] intValue]) continue;
    if(!ref[@"pid"] && cuIsOwnHelper(a)) continue;
    if(bundle && !matchesName(a.bundleIdentifier,bundle)) continue;
    if(name && !matchesName(a.localizedName,name)) continue;
    [hits addObject:a];
  }
  if(hits.count>1) {
    NSMutableArray<NSRunningApplication *> *regular=[NSMutableArray array];
    for(NSRunningApplication *a in hits) {
      if([a respondsToSelector:@selector(activationPolicy)] && a.activationPolicy==NSApplicationActivationPolicyRegular) [regular addObject:a];
    }
    if(regular.count==1) return regular.firstObject;
    NSMutableArray *desc=[NSMutableArray array];
    for(NSRunningApplication *a in hits) [desc addObject:[NSString stringWithFormat:@"%@ (pid %d)",a.localizedName?:@"?",a.processIdentifier]];
    @throw [NSException exceptionWithName:@"app" reason:[NSString stringWithFormat:@"several running applications match (%@); pass pid to choose one",[desc componentsJoinedByString:@", "]] userInfo:nil];
  }
  return hits.firstObject;
}
static CGEventRef textEvent(NSString *text, BOOL down) {
  UniChar *chars=calloc(text.length,sizeof(UniChar)); [text getCharacters:chars range:NSMakeRange(0,text.length)];
  CGEventRef event=CGEventCreateKeyboardEvent(NULL,0,down);
#ifdef CU_TEST
  // Simulate physical modifier state without posting a system key event.
  CGEventSetFlags(event,cuTestInheritedTextFlags);
#endif
  // Literal text must not inherit the user's held Command/Control/Option/Shift.
  CGEventSetFlags(event,0);
  CGEventKeyboardSetUnicodeString(event,text.length,chars); free(chars); return event;
}
static BOOL cuTextRole(NSString *role) {
  return [@[@"AXTextField",@"AXTextArea",@"AXComboBox",@"AXSearchField",@"AXSecureTextField",@"AXWebArea"] containsObject:role];
}
/**
 * Whether an element lives inside a browser/webview subtree. Chromium accepts
 * AXSelectedText and AXValue writes on web controls and then ignores them —
 * or, worse, a numeric control coerces the write to empty. Web elements get
 * real keystrokes (after AXFocused) instead of semantic writes.
 */
static BOOL axHasWebAncestor(AXUIElementRef el) {
  // `node` stays an `id` so ARC keeps each ancestor alive through the walk —
  // a raw AXUIElementRef would dangle the moment `parent` is reassigned.
  id node=(__bridge id)el;
  for(int depth=0;node && depth<64;depth++) {
    NSString *role=attr((__bridge AXUIElementRef)node,@"AXRole");
    if([role isEqual:@"AXWebArea"]) return YES;
    id parent=attr((__bridge AXUIElementRef)node,@"AXParent");
    if(!parent || CFEqual((CFTypeRef)parent,(CFTypeRef)node)) break;
    node=parent;
  }
  return NO;
}
// Without a readable selection range only an exact append can be verified.
// Matching length or an already-present suffix is not evidence of delivery.
static BOOL cuTypeVerified(NSString *before, NSString *after, NSString *text) {
  return before && after && [after isEqual:[before stringByAppendingString:text]];
}
static id cuFocusedElement(pid_t pid) {
  AXUIElementRef appEl=AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(appEl,2.0);
  axPrepare(appEl);
  id focused=attr(appEl,@"AXFocusedUIElement");
  CFRelease(appEl);
  return focused;
}
static BOOL cuExcelCell(id element) {
  id node=element;
  for(int depth=0;depth<4 && node;depth++) {
    AXUIElementRef item=(__bridge AXUIElementRef)node;
    NSString *role=attr(item,@"AXRole");
    if([role isEqual:@"AXCell"] && [attr(item,@"AXSelected") boolValue]) {
      id row=attr(item,@"AXParent");
      if(!row || ![attr((__bridge AXUIElementRef)row,@"AXRole") isEqual:@"AXRow"]) return NO;
      id table=attr((__bridge AXUIElementRef)row,@"AXParent");
      return table && [attr((__bridge AXUIElementRef)table,@"AXRole") isEqual:@"AXTable"];
    }
    if(![role isEqual:@"AXGroup"] && ![role isEqual:@"AXCell"] && !(depth==0 && [role isEqual:@"AXTextArea"])) return NO;
    node=attr(item,@"AXParent");
  }
  return NO;
}
static BOOL cuExcelEditMirror(AXUIElementRef el) {
  return [attr(el,@"AXRole") isEqual:@"AXTextArea"] && [attr(el,@"AXDescription") isEqual:@"Edit Cell"] &&
    ![attr(el,@"AXIdentifier") isEqual:@"XLIncellEditor"];
}
static NSString *cuEditorKind(NSString *bundle, id element) {
  if(!element) return nil;
  AXUIElementRef el=(__bridge AXUIElementRef)element;
  if([bundle isEqual:@"com.microsoft.Excel"] && ([attr(el,@"AXIdentifier") isEqual:@"XLIncellEditor"] || cuExcelEditMirror(el))) return @"excel-cell";
  if([bundle isEqual:@"com.apple.finder"] && [attr(el,@"AXIdentifier") isEqual:@"ShrinkToFit Text Field"]) return @"finder-rename";
  return nil;
}
static BOOL cuEditorGeometry(BOOL finder, CGRect field, CGRect window, CGRect parent) {
  if(CGRectIsEmpty(field) || CGRectIsEmpty(window) || !CGRectContainsRect(parent,field) || !CGRectContainsRect(window,field)) return NO;
  return !finder || (window.size.width-field.size.width<=12 && window.size.height-field.size.height<=12);
}
static id cuExcelBar(id document, uint32_t wid, BOOL editing) {
  if(!document || !wid) return nil;
  id bar=nil, enter=nil;
  for(id child in attr((__bridge AXUIElementRef)document,@"AXChildren")) {
    NSString *identifier=attr((__bridge AXUIElementRef)child,@"AXIdentifier");
    if([identifier isEqual:@"XLFormulaEditor"]) bar=child;
    if([identifier isEqual:@"EnterButton"]) enter=child;
    if(bar && enter) break;
  }
  if(!bar || !enter) return nil;
  AXUIElementRef field=(__bridge AXUIElementRef)bar, button=(__bridge AXUIElementRef)enter;
  uint32_t number=0;
  if(![attr(button,@"AXRole") isEqual:@"AXButton"] || ![attr(button,@"AXEnabled") isEqual:@(editing)] ||
     ![attr(field,@"AXRole") isEqual:@"AXTextArea"] || [attr(field,@"AXSubrole") isEqual:@"AXSecureTextField"] ||
     ![attr(field,@"AXEnabled") boolValue] || (editing && ![attr(field,@"AXFocused") boolValue]) ||
     cuAXWindowNumber(field,&number)!=kAXErrorSuccess || number!=wid ||
     cuAXWindowNumber(button,&number)!=kAXErrorSuccess || number!=wid) return nil;
  return bar;
}
static NSString *cuExcelBarText(id bar) {
  if(!bar) return nil;
  AXUIElementRef field=(__bridge AXUIElementRef)bar;
  NSNumber *length=attr(field,@"AXNumberOfCharacters");
  if(![length isKindOfClass:NSNumber.class] || length.unsignedIntegerValue>65536) return nil;
  CFRange all=CFRangeMake(0,length.integerValue);
  AXValueRef range=AXValueCreate(kAXValueCFRangeType,&all);
  if(!range) return nil;
  CFTypeRef text=NULL;
  AXError err=AXUIElementCopyParameterizedAttributeValue(field,kAXStringForRangeParameterizedAttribute,range,&text);
  CFRelease(range);
  id formula=CFBridgingRelease(text);
  return err==kAXErrorSuccess && [formula isKindOfClass:NSString.class] && [formula length]==length.unsignedIntegerValue?formula:nil;
}
static id cuEditorControl(id element, id current, NSString *kind, id document, uint32_t wid) {
  if(!element || ![element isEqual:current]) return nil;
  AXUIElementRef el=(__bridge AXUIElementRef)element;
  if([attr(el,@"AXSubrole") isEqual:@"AXSecureTextField"]) return nil;
  BOOL finder=[kind isEqual:@"finder-rename"];
  if(!finder && ![attr(el,@"AXIdentifier") isEqual:@"XLIncellEditor"])
    return cuExcelCell(element)?cuExcelBar(document,wid,YES):nil;
  if(finder && ![attr(el,@"AXIdentifier") isEqual:@"ShrinkToFit Text Field"]) return nil;
  return [attr(el,@"AXRole") isEqual:finder?@"AXTextField":@"AXTextArea"] &&
    [attr(el,@"AXEnabled") boolValue] && [attr(el,@"AXFocused") boolValue]?element:nil;
}
static NSDictionary *cuReadEditor(NSRunningApplication *app, id element, NSString *kind, CGRect *frame, id *control) {
  if(!element || !kind || ![app.bundleIdentifier isEqual:[kind isEqual:@"finder-rename"]?@"com.apple.finder":@"com.microsoft.Excel"]) return nil;
  AXUIElementRef el=(__bridge AXUIElementRef)element;
  pid_t pid=app.processIdentifier, owner=0;
  uint32_t wid=0, parentID=0;
  CGRect field, window=CGRectZero, parent=CGRectZero;
  if(pid<=0 || app.terminated || AXUIElementGetPid(el,&owner)!=kAXErrorSuccess || owner!=pid ||
     cuAXWindowNumber(el,&wid)!=kAXErrorSuccess || !wid || !cuWindowRecord(wid,&window,&owner,YES) || owner!=pid ||
     !cuFrame(el,&field)) return nil;
  id application=CFBridgingRelease(AXUIElementCreateApplication(pid));
  AXUIElementRef ax=(__bridge AXUIElementRef)application;
  AXUIElementSetMessagingTimeout(ax,1.0);
  BOOL finder=[kind isEqual:@"finder-rename"];
  CFTypeRef rawWindow=NULL;
  AXError status=AXUIElementCopyAttributeValue(ax,kAXFocusedWindowAttribute,&rawWindow);
  id focusedWindow=CFBridgingRelease(rawWindow);
  if(status!=kAXErrorSuccess && !(finder && status==kAXErrorNoValue)) return nil;
  if(finder && ((focusedWindow && ![element isEqual:focusedWindow]) || ![attr(ax,@"AXWindows") containsObject:element])) return nil;
  id document=finder?attr(ax,@"AXMainWindow"):focusedWindow;
  if(!document || ![attr((__bridge AXUIElementRef)document,@"AXRole") isEqual:@"AXWindow"] ||
     cuAXWindowNumber((__bridge AXUIElementRef)document,&parentID)!=kAXErrorSuccess || !parentID ||
     (finder ? parentID==wid : parentID!=wid) || !cuWindowRecord(parentID,&parent,&owner,YES) || owner!=pid ||
     !cuEditorGeometry(finder,field,window,parent)) return nil;
  id recipient=cuEditorControl(element,attr(ax,@"AXFocusedUIElement"),kind,document,wid);
  if(!recipient) return nil;
  if(control) *control=recipient;
  if(frame) *frame=window;
  return @{@"kind":kind,@"pid":@(pid),@"window":@(wid),@"document":@(parentID),@"origin":finder?@[]:@[@(field.origin.x),@(field.origin.y)]};
}
static NSDictionary *cuLiveEditor(NSRunningApplication *app, id element, NSString *kind, CGRect *frame) {
  return cuReadEditor(app,element,kind,frame,nil);
}
static BOOL cuSameEditor(NSDictionary *live, NSDictionary *initial, const cuBgLease *lease) {
  uint32_t destination=lease?lease->postWin:[initial[@"window"] unsignedIntValue];
  return destination && [live[@"window"] unsignedIntValue]==destination && (!initial || [live isEqual:initial]);
}
static NSString *cuEditorText(id element, id recipient) {
  if(!recipient) return nil;
  if(element!=recipient) return cuExcelBarText(recipient);
  id value=attr((__bridge AXUIElementRef)recipient,@"AXValue");
  return [value isKindOfClass:NSString.class]?value:nil;
}
static void cuRefuseEditor(void) {
  @throw [NSException exceptionWithName:@"focus" reason:@"editor_focus_unconfirmed: the active editor or its exact window changed. Observe before continuing. No input was sent for this step." userInfo:nil];
}
static NSDictionary *cuBoundEditor(NSDictionary *editor, NSString *value) {
  if(!editor || ![value isKindOfClass:NSString.class]) return nil;
  NSData *bytes=[value dataUsingEncoding:NSUTF8StringEncoding];
  if(!bytes || bytes.length>UINT32_MAX) return nil;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(bytes.bytes,(CC_LONG)bytes.length,digest);
  NSMutableDictionary *bound=[editor mutableCopy];
  bound[@"native_ref"]=[[NSData dataWithBytes:digest length:sizeof digest] base64EncodedStringWithOptions:0];
  return bound;
}
static NSDictionary *cuEditorLease(NSRunningApplication *app, id element, NSString *kind, NSDictionary *args, cuBgLease *lease) {
  cuRequireLease(args);
  cuCheckCancelled();
  CGRect frame=CGRectZero;
  id control=nil;
  NSDictionary *editor=cuReadEditor(app,element,kind,&frame,&control);
  if(!editor || !cuResolveBgPointer()) cuRefuseEditor();
  if(args[@"expected_editor"] && ![cuBoundEditor(editor,cuEditorText(element,control)) isEqual:args[@"expected_editor"]]) cuRefuseEditor();
  lease->postPid=lease->targetPid=app.processIdentifier;
  lease->postWin=[editor[@"window"] unsignedIntValue];
  lease->origin=frame.origin;
  return editor;
}
static BOOL cuExcelGridElement(id element) {
  if(!element) return NO;
  AXUIElementRef el=(__bridge AXUIElementRef)element;
  if([attr(el,@"AXRole") isEqual:@"AXLayoutArea"]) return YES;
  if([attr(el,@"AXRole") isEqual:@"AXTextArea"] &&
      (![attr(el,@"AXFocused") boolValue] || cuEditorKind(@"com.microsoft.Excel",element))) return NO;
  return cuExcelCell(element);
}
static BOOL cuEditorClosed(NSRunningApplication *app, NSDictionary *editor) {
  BOOL finder=[editor[@"kind"] isEqual:@"finder-rename"];
  pid_t pid=app.processIdentifier;
  uint32_t document=[editor[@"document"] unsignedIntValue];
  for(int attempt=0;attempt<7;attempt++) {
    if(attempt) usleep(20000);
    cuCheckCancelled();
    id current=cuFocusedElement(pid);
    if(!current) continue;
    AXUIElementRef el=(__bridge AXUIElementRef)current;
    NSString *role=attr(el,@"AXRole");
    uint32_t wid=0;
    if((finder?[@[@"AXOutline",@"AXList",@"AXBrowser"] containsObject:role?:@""]:cuExcelGridElement(current)) &&
       cuAXWindowNumber(el,&wid)==kAXErrorSuccess && wid==document && cuAppKeyWindowIs(pid,document) &&
       (finder ? !cuWindowInfoForNumber([editor[@"window"] unsignedIntValue],nil,nil) :
         ([role isEqual:@"AXLayoutArea"] || cuExcelBar(attr(el,@"AXWindow"),document,NO)!=nil))) return YES;
  }
  return NO;
}
static NSDictionary *cuOpenedRenameEditor(NSRunningApplication *app, uint32_t document) {
  for(int attempt=0;attempt<6;attempt++) {
    if(attempt) usleep(20000);
    cuCheckCancelled();
    id active=cuFocusedElement(app.processIdentifier);
    NSDictionary *editor=cuLiveEditor(app,active,@"finder-rename",nil);
    if([editor[@"document"] unsignedIntValue]==document) return editor;
  }
  return nil;
}
/**
 * Resolve a {windowIndex, path} element target inside the app's AX tree.
 * Returns nil when the window or any path step no longer exists — the same
 * staleness contract as the element-action tools.
 */
static NSArray *cuMenuChildren(AXUIElementRef parent) {
  NSMutableArray *items=[NSMutableArray array];
  for(id child in attr(parent,@"AXChildren")) {
    NSString *role=attr((__bridge AXUIElementRef)child,@"AXRole");
    if([role isEqual:@"AXMenu"]) [items addObjectsFromArray:attr((__bridge AXUIElementRef)child,@"AXChildren")?:@[]];
    else if([role isEqual:@"AXMenuItem"] || [role isEqual:@"AXMenuBarItem"]) [items addObject:child];
  }
  return items;
}
static NSArray<NSString *> *cuMenuAvailableLabels(AXUIElementRef parent, NSString *role) {
  if(!parent) return @[];
  NSMutableArray<NSString *> *avail=[NSMutableArray array];
  NSMutableSet<NSString *> *seen=[NSMutableSet set];
  for(id item in cuMenuChildren(parent)) {
    if(![attr((__bridge AXUIElementRef)item,@"AXRole") isEqual:role]) continue;
    id raw=info((__bridge AXUIElementRef)item,0,0,@[])[@"label"];
    if(cuIsBlankString(raw)) continue;
    NSString *label=(NSString *)raw;
    if([seen containsObject:label]) continue;
    [seen addObject:label];
    [avail addObject:label];
    if(avail.count>=20) break;
  }
  return avail;
}
static NSString *cuMenuNotFoundReason(NSString *wanted, NSArray *pressed, NSArray<NSString *> *available) {
  NSString *under=[pressed componentsJoinedByString:@" ▸ "];
  if(available.count>0) {
    return [NSString stringWithFormat:@"menu_item_not_found: %@ under %@; available: %@; use the exact observed title",wanted,under,[available componentsJoinedByString:@", "]];
  }
  return [NSString stringWithFormat:@"menu_item_not_found: %@ under %@; use the exact observed title",wanted,under];
}
static BOOL cuCloseMenus(pid_t pid, id menu) {
#ifdef CU_TEST
  if([menu isKindOfClass:NSDictionary.class]) return YES;
#endif
  if(menu) AXUIElementPerformAction((__bridge AXUIElementRef)menu,CFSTR("AXCancel"));
  if(!cuResolveBgPointer()) return !cuMenuOpenForApp(pid);
  for(int i=0;i<32 && cuMenuOpenForApp(pid);i++) {
    for(int down=1;down>=0;down--) {
      CGEventRef e=CGEventCreateKeyboardEvent(NULL,53,down); CGEventSetFlags(e,0);
      cuPidPost(pid,e,NO); CFRelease(e);
    }
    usleep(20000);
  }
  return !cuMenuOpenForApp(pid) && !cuMenuSearchCut;
}
static NSString *cuMenuTitleKey(NSString *title) {
  NSMutableString *key=[[title stringByReplacingOccurrencesOfString:@"..." withString:@"\u2026"] mutableCopy];
  for(NSUInteger i=0;i<key.length;i++) {
    unichar c=[key characterAtIndex:i];
    if(c>='A' && c<='Z') [key replaceCharactersInRange:NSMakeRange(i,1) withString:[NSString stringWithFormat:@"%c",c+32]];
  }
  while([key hasSuffix:@"\u2026"] || [key hasSuffix:@" "]) [key deleteCharactersInRange:NSMakeRange(key.length-1,1)];
  return key;
}
static NSArray *cuMenuMatches(AXUIElementRef parent, NSString *role, NSString *wanted) {
  NSMutableArray *exact=[NSMutableArray array],*close=[NSMutableArray array];
  NSString *key=cuMenuTitleKey(wanted);
  for(id item in cuMenuChildren(parent)) {
    if(![attr((__bridge AXUIElementRef)item,@"AXRole") isEqual:role]) continue;
    id label=info((__bridge AXUIElementRef)item,0,0,@[])[@"label"];
    if(![label isKindOfClass:NSString.class]) continue;
    if([label isEqual:wanted]) [exact addObject:item];
    else if(key.length && [cuMenuTitleKey(label) isEqual:key]) [close addObject:item];
  }
  return exact.count?exact:close;
}
static NSDictionary *cuInvokeMenuPath(AXUIElementRef app, pid_t pid, NSDictionary *args, BOOL openAll) {
  NSArray *path=args[@"path"];
  if(![path isKindOfClass:NSArray.class] || !path.count) @throw [NSException exceptionWithName:@"args" reason:@"invoke_menu needs a non-empty menu path" userInfo:nil];
  for(id title in path) if(![title isKindOfClass:NSString.class] || ![title length]) @throw [NSException exceptionWithName:@"args" reason:@"menu titles must be non-empty strings" userInfo:nil];
  id menu=attr(app,@"AXMenuBar"),parent=menu;
  if(!menu) @throw [NSException exceptionWithName:@"menu_item_not_found" reason:@"menu_item_not_found: this app has no menu bar" userInfo:nil];
  BOOL isFake=NO;
#ifdef CU_TEST
  isFake=[(__bridge id)app isKindOfClass:NSDictionary.class];
#endif
  NSMutableArray *pressed=[NSMutableArray array];
  BOOL finished=NO,opened=NO,reopen=NO;
  NSTimeInterval deadline=NSProcessInfo.processInfo.systemUptime+14;
  double yielded=cuYieldToUser(args);
  @try {
    for(NSUInteger level=0;level<path.count;level++) {
      cuCheckCancelled();
      NSString *wanted=path[level],*role=level==0?@"AXMenuBarItem":@"AXMenuItem";
      id found=nil;
      NSTimeInterval until=isFake?0:MIN(deadline,NSProcessInfo.processInfo.systemUptime+1.5);
      do {
        NSArray *matches=cuMenuMatches((__bridge AXUIElementRef)parent,role,wanted);
        if(matches.count>1) @throw [NSException exceptionWithName:@"menu_item_ambiguous" reason:[NSString stringWithFormat:@"menu_item_ambiguous: more than one %@ under %@",wanted,[pressed componentsJoinedByString:@" ▸ "]] userInfo:nil];
        found=matches.firstObject;
        if(found || NSProcessInfo.processInfo.systemUptime>=until) break;
        usleep(30000); cuCheckCancelled();
      } while(YES);
      if(!found) {
        NSArray<NSString *> *available=cuMenuAvailableLabels((__bridge AXUIElementRef)parent,role);
        @throw [NSException exceptionWithName:@"menu_item_not_found" reason:cuMenuNotFoundReason(wanted,pressed,available) userInfo:nil];
      }
      id enabled=attr((__bridge AXUIElementRef)found,@"AXEnabled");
      if(enabled && ![enabled boolValue] && level>0 && !opened && !openAll) { reopen=YES; break; }
      if(enabled && ![enabled boolValue]) @throw [NSException exceptionWithName:@"menu_item_disabled" reason:[NSString stringWithFormat:@"menu_item_disabled: %@ is disabled",wanted] userInfo:nil];
      BOOL leaf=level+1==path.count;
      id title=info((__bridge AXUIElementRef)found,0,0,@[])[@"label"]?:wanted;
      if(!leaf && !openAll && cuMenuMatches((__bridge AXUIElementRef)found,@"AXMenuItem",path[level+1]).count) { [pressed addObject:title]; parent=found; continue; }
      if(!leaf && !openAll && !opened && level>0) { reopen=YES; break; }
      NSArray *actions=cuActions((__bridge AXUIElementRef)found);
      if(!leaf) opened=YES;
      NSString *action=level+1==path.count && [actions containsObject:@"AXPick"]?@"AXPick":@"AXPress";
      if(![actions containsObject:action]) @throw [NSException exceptionWithName:@"action" reason:@"the menu item does not advertise the requested accessibility action" userInfo:nil];
      cuCheckCancelled();
      AXError e=kAXErrorSuccess;
#ifdef CU_TEST
      if(isFake) [args[@"presses"] addObject:title];
#endif
      if(!isFake) e=AXUIElementPerformAction((__bridge AXUIElementRef)found,(__bridge CFStringRef)action);
      if(e!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"menu accessibility action failed: %d",e] userInfo:nil];
      [pressed addObject:title]; parent=found;
    }
    if(!reopen) {
      finished=YES;
      return @{@"action_sent":@YES,@"strategy":@"a11y",@"route":@"accessibility",@"delivery":@"background",@"menu":pressed,@"front_lease":@NO,@"verified":@NO,@"verification_required":@"observation",@"yield_ms":@(round(yielded))};
    }
  } @catch(NSException *error) {
    BOOL closed=cuCloseMenus(pid,menu);
    @throw [NSException exceptionWithName:error.name reason:[error.reason stringByAppendingFormat:@"; menu cleanup %@; observe before another command",closed?@"confirmed":@"unconfirmed"] userInfo:nil];
  } @finally { if(finished && opened) cuCloseMenus(pid,menu); }
  return cuInvokeMenuPath(app,pid,args,YES);
}
static NSDictionary *cuInvokeMenu(AXUIElementRef app, pid_t pid, NSDictionary *args) {
  return cuInvokeMenuPath(app,pid,args,NO);
}
static id cuResolvePathTarget(pid_t pid, NSDictionary *t) {
  AXUIElementRef appEl = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(appEl, 2.0);
  axPrepare(appEl);
  NSArray *ws = cuOrderedAXWindows(attr(appEl, @"AXWindows") ?: @[], pid);
  NSInteger wi = [t[@"windowIndex"] integerValue];
  id el = wi == -1 ? attr(appEl, @"AXMenuBar") : wi == -2 ? (__bridge id)appEl : (wi >= 0 && wi < ws.count ? ws[wi] : nil);
  for(NSNumber *i in t[@"path"] ?: @[]) {
    el = cuChildAt(el, i.unsignedIntegerValue);
    if(!el) break;
  }
  CFRelease(appEl);
  return el;
}
static NSString *cuRequireSelectionControl(AXUIElementRef el) {
  NSString *role=attr(el,@"AXRole");
  id enabled=attr(el,@"AXEnabled");
  if(!role || [role isEqual:@"AXSecureTextField"] || [attr(el,@"AXSubrole") isEqual:@"AXSecureTextField"] || (enabled && ![enabled boolValue]))
    @throw [NSException exceptionWithName:@"selection" reason:@"select_text_failed: cannot select text in an unknown, secure or disabled control" userInfo:nil];
  return role;
}
static id cuFocusTextTargetForAction(id element, NSDictionary *args, BOOL selecting) {
  id recipient=element;
  BOOL combo = [attr((__bridge AXUIElementRef)element,@"AXRole") isEqual:@"AXComboBox"];
  if(combo) {
    NSMutableArray *fields=[NSMutableArray array];
    for(id child in attr((__bridge AXUIElementRef)element,@"AXChildren")) {
      NSString *role=attr((__bridge AXUIElementRef)child,@"AXRole");
      if([@[@"AXTextField",@"AXTextArea",@"AXSearchField",@"AXSecureTextField"] containsObject:role]) [fields addObject:child];
    }
    if(selecting && fields.count>1) @throw [NSException exceptionWithName:@"selection" reason:@"select_text_failed: the combo box has multiple editable children" userInfo:nil];
    if(fields.count==1) {
      recipient=fields[0];
      if(selecting) cuRequireSelectionControl((__bridge AXUIElementRef)recipient);
    }
  }
  if([args[@"focus_lease"] boolValue]) {
    NSRunningApplication *app=resolve(args[@"input_app_ref"]);
    NSString *kind=cuEditorKind(app.bundleIdentifier,recipient);
    if(kind) {
      if(!cuLiveEditor(app,recipient,kind,nil)) cuRefuseEditor();
      return recipient;
    }
    uint32_t window=0;
    if(!app || !cuElementWindow(recipient,app.processIdentifier,&window,nil,nil))
      @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: the editable control's exact window did not resolve; observe again. No text or key was sent." userInfo:nil];
    if(!cuAppKeyWindowIs(app.processIdentifier,window)) {
      cuBgLease lease={0}; NSString *why=nil;
      if(!cuResolveBgPointer() || !cuBgLeaseBegin(app,window,YES,args,&lease,&why))
        @throw [NSException exceptionWithName:@"focus" reason:why?:@"text_focus_unconfirmed: the editable control's window could not acquire keyboard focus; no text or key was sent" userInfo:nil];
    }
  }
  if([attr((__bridge AXUIElementRef)recipient,@"AXFocused") boolValue]) return recipient;
  if(AXUIElementSetAttributeValue((__bridge AXUIElementRef)recipient,kAXFocusedAttribute,kCFBooleanTrue) != kAXErrorSuccess) return nil;
  pid_t pid = 0;
  AXUIElementGetPid((__bridge AXUIElementRef)recipient, &pid);
  for(int attempt = 0; attempt < 12; attempt++) {
    usleep(50000);
    cuCheckCancelled();
    if([attr((__bridge AXUIElementRef)recipient,@"AXFocused") boolValue]) return recipient;
    id focused = pid > 0 ? cuFocusedElement(pid) : nil;
    if(focused && CFEqual((__bridge CFTypeRef)focused,(__bridge CFTypeRef)recipient)) return recipient;
    if(combo && !selecting && focused && cuTextRole(attr((__bridge AXUIElementRef)focused,@"AXRole"))) {
      id parent = focused;
      for(int depth = 0; parent && depth < 32; depth++) {
        if(CFEqual((__bridge CFTypeRef)parent,(__bridge CFTypeRef)element)) return focused;
        parent = attr((__bridge AXUIElementRef)parent,@"AXParent");
      }
    }
  }
  return nil;
}
static id cuFocusTextTarget(id element, NSDictionary *args) {
  return cuFocusTextTargetForAction(element,args,NO);
}
static BOOL cuHasSelection(AXUIElementRef field, CFRange requested, BOOL needsFocus) {
  id value=attr(field,@"AXSelectedTextRange");
  CFRange selected;
  return value && CFGetTypeID((__bridge CFTypeRef)value)==AXValueGetTypeID() && AXValueGetValue((__bridge AXValueRef)value,kAXValueCFRangeType,&selected)
    && selected.location==requested.location && selected.length==requested.length
    && (!needsFocus || [attr(field,@"AXFocused") boolValue]);
}
static NSDictionary *cuSelectText(id element, NSDictionary *args, pid_t pid) {
  NSArray *parts=args[@"text_range"];
  if(![parts isKindOfClass:NSArray.class] || parts.count!=2)
    @throw [NSException exceptionWithName:@"range" reason:@"text_range must be [start, length]" userInfo:nil];
  for(NSNumber *part in parts) {
    if(![part isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)part)==CFBooleanGetTypeID()
       || part.doubleValue<0 || part.doubleValue>9007199254740991.0 || part.doubleValue!=part.integerValue)
      @throw [NSException exceptionWithName:@"range" reason:@"text_range must contain two nonnegative safe integers" userInfo:nil];
  }
  CFRange requested=CFRangeMake([parts[0] integerValue],[parts[1] integerValue]);
  if([args[@"focus_lease"] boolValue]) {
    NSDictionary *input=args[@"input_app_ref"];
    if(pid<=0 || ![input isKindOfClass:NSDictionary.class] || ![input[@"pid"] isEqual:@(pid)])
      @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: the selection target does not match the bound input application. No selection was sent." userInfo:nil];
  }
  AXUIElementRef el=(__bridge AXUIElementRef)element;
  NSString *role=cuRequireSelectionControl(el);
  BOOL needsFocus=cuTextRole(role) && ![role isEqual:@"AXWebArea"];
  id recipient=element;
  if(needsFocus) {
    cuCheckCancelled();
    recipient=cuFocusTextTargetForAction(element,args,YES);
    if(!recipient) @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: the target did not acquire focus. No selection was sent." userInfo:nil];
    @try {
      cuValidateElementIdentity(el,args[@"target"]);
    } @catch(NSException *error) {
      if(![error.name isEqual:@"stale"]) @throw;
      @throw [NSException exceptionWithName:@"selection" reason:[NSString stringWithFormat:@"select_text_failed: the target changed during focus. No selection was sent. %@",error.reason] userInfo:nil];
    }
  }
  AXUIElementRef field=(__bridge AXUIElementRef)recipient;
  if(!cuSettable(field,@"AXSelectedTextRange"))
    @throw [NSException exceptionWithName:@"selection" reason:@"select_text_failed: this control does not support text selection" userInfo:nil];
  NSNumber *count=attr(field,@"AXNumberOfCharacters");
  if([count isKindOfClass:NSNumber.class] && (requested.location>count.integerValue || requested.length>count.integerValue-requested.location))
    @throw [NSException exceptionWithName:@"range" reason:@"select_text_failed: requested range exceeds the control's text length" userInfo:nil];
  if(field!=el) cuRequireSelectionControl(el);
  cuRequireSelectionControl(field);
  cuCheckCancelled();
  AXValueRef selection=AXValueCreate(kAXValueCFRangeType,&requested);
  AXError error=AXUIElementSetAttributeValue(field,kAXSelectedTextRangeAttribute,selection);
  CFRelease(selection);
  if(error!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"accessibility selection failed: %d",error] userInfo:nil];
  for(int attempt=0;attempt<5;attempt++) {
    if(attempt) { usleep(20000); cuCheckCancelled(); }
    if(cuHasSelection(field,requested,needsFocus))
      return @{@"action_sent":@YES,@"strategy":@"a11y",@"verified":@YES,@"verification_scope":@"selected-text-range",@"text_range":parts};
  }
  return @{@"action_sent":@YES,@"strategy":@"a11y",@"verified":@NO,@"verification_scope":@"selected-text-range",@"verification_required":@"observation"};
}
static AXError cuReplaceTextArea(id element, NSDictionary *args, pid_t pid) {
  AXUIElementRef field=(__bridge AXUIElementRef)element;
  cuRequireSelectionControl(field);
  NSString *before=attr(field,@"AXValue");
  if(![before isKindOfClass:NSString.class]) @throw [NSException exceptionWithName:@"value" reason:@"the text area's current value is unavailable; observe before replacing it" userInfo:nil];
  NSMutableDictionary *select=[args mutableCopy];
  select[@"text_range"]=@[@0,@(before.length)];
  NSDictionary *receipt=cuSelectText(element,select,pid);
  if([receipt[@"verified"] boolValue]) {
    @try {
      cuValidateElementIdentity(field,args[@"target"]);
      cuRequireSelectionControl(field);
    } @catch(NSException *error) {
      @throw [NSException exceptionWithName:@"selection" reason:@"selection_not_verified: the selected text area changed before replacement. No replacement was sent." userInfo:nil];
    }
    if([attr(field,@"AXValue") isEqual:before] && cuHasSelection(field,CFRangeMake(0,before.length),YES)) {
      cuCheckCancelled();
      return AXUIElementSetAttributeValue(field,kAXSelectedTextAttribute,(__bridge CFStringRef)args[@"value"]);
    }
  }
  @throw [NSException exceptionWithName:@"selection" reason:@"selection_not_verified: the complete text-area selection could not be confirmed. No replacement was sent. Observe before editing again." userInfo:nil];
}
/**
 * Type into whatever holds focus in the bound app, then prove it landed.
 * Dispatch succeeding is not delivery (a process with no text receiver drops
 * the events silently), so the receipt reports `verified` from the focused
 * control's own value. Failure to verify is reported, not thrown — the events
 * already went out. The one throw is before any event is posted: a focused
 * element that is clearly not a text control.
 */
static BOOL cuFallbackInputWindowForPid(pid_t pid, uint32_t *outWin, CGRect *outFrame, NSString **outRole) {
  if(pid <= 0) return NO;
  AXUIElementRef appEl = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(appEl, 1.5);
  axPrepare(appEl);
  uint32_t wid = 0;
  CGRect frame = CGRectZero;
  NSString *role = nil;
  @try {
    for(NSString *attrName in @[@"AXFocusedWindow", @"AXMainWindow"]) {
      id w = attr(appEl, attrName);
      uint32_t candWid = 0;
      NSString *candRole = nil;
      CGRect candFrame = CGRectZero;
      if(w && cuElementWindow(w, pid, &candWid, NULL, &candRole) && candWid > 0
         && cuWindowInfoForNumber(candWid, &candFrame, NULL)
         && !cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w, candFrame, candWid)) {
        wid = candWid; frame = candFrame; role = candRole ?: @"AXWindow";
        break;
      }
    }
    if(!wid) {
      uint32_t parkedWid = cuFirstParkedWindowForPid(pid);
      CGRect candFrame = CGRectZero;
      pid_t owner = 0;
      if(parkedWid > 0 && cuWindowInfoForNumber(parkedWid, &candFrame, &owner) && owner == pid) {
        wid = parkedWid; frame = candFrame; role = @"AXWindow";
      }
    }
    if(!wid) {
      NSArray *ws = cuOrderedAXWindows(attr(appEl, @"AXWindows") ?: @[], pid);
      uint32_t primWid = 0;
      CGRect primFrame = CGRectZero;
      if(cuSelectPrimaryAXWindow(appEl, ws, pid, 0, NULL, &primWid, &primFrame) && primWid > 0
         && cuWindowInfoForNumber(primWid, &primFrame, NULL)) {
        wid = primWid; frame = primFrame; role = @"AXWindow";
      }
    }
  } @finally {
    CFRelease(appEl);
  }
  if(!wid) return NO;
  if(outWin) *outWin = wid;
  if(outFrame) *outFrame = frame;
  if(outRole) *outRole = role;
  return YES;
}
static uint64_t cuDemoSeed(void) {
  uint64_t hi = (uint64_t)arc4random();
  uint64_t lo = (uint64_t)arc4random();
  uint64_t s = (hi << 32) | lo;
  return s ? s : 0x9E3779B97F4A7C15ULL;
}
static double cuDemoRandUnit(uint64_t *rng) {
  uint64_t x = (rng && *rng) ? *rng : 0x9E3779B97F4A7C15ULL;
  x ^= x << 13;
  x ^= x >> 7;
  x ^= x << 17;
  if(rng) *rng = x;
  return (double)(x >> 11) * (1.0 / 9007199254740992.0);
}
static double cuDemoRandRange(uint64_t *rng, double lo, double hi) {
  return lo + (hi - lo) * cuDemoRandUnit(rng);
}
static void cuDemoSleepMs(double ms) {
  if(ms <= 0.0) { cuCheckCancelled(); return; }
  double end = NSProcessInfo.processInfo.systemUptime + ms / 1000.0;
  for(;;) {
    cuCheckCancelled();
    double leftMs = (end - NSProcessInfo.processInfo.systemUptime) * 1000.0;
    if(leftMs <= 0.5) break;
    double slice = leftMs > 15.0 ? 15.0 : leftMs;
    usleep((useconds_t)(slice * 1000.0));
  }
}
static NSArray<NSDictionary *> *cuDemoPlanMove(CGPoint start, CGPoint dest, BOOL dragged, uint64_t *rng) {
  double dx = dest.x - start.x, dy = dest.y - start.y;
  double dist = hypot(dx, dy);
  if(dist < 1.5) return @[@{@"x": @(dest.x), @"y": @(dest.y), @"wait_ms": @(0.0)}];
  double rawMs = dragged
    ? (175.0 + 155.0 * log2(1.0 + dist / 35.0))
    : (110.0 + 135.0 * log2(1.0 + dist / 35.0));
  double minMs = dragged ? 220.0 : 120.0;
  double maxMs = dragged ? 620.0 : 520.0;
  double durationMs = fmin(maxMs, fmax(minMs, rawMs)) * cuDemoRandRange(rng, 0.88, 1.12);
  NSInteger frames = MAX(10, MIN(72, (NSInteger)llround(durationMs / 11.0)));
  double stepMs = durationMs / (double)frames;
  double nx = -dy / dist, ny = dx / dist;
  double sign = cuDemoRandUnit(rng) < 0.5 ? -1.0 : 1.0;
  double arcFrac = dragged ? cuDemoRandRange(rng, 0.015, 0.05) : cuDemoRandRange(rng, 0.03, 0.095);
  double arc = sign * fmin(dragged ? 22.0 : 42.0, dist * arcFrac);
  double t1 = cuDemoRandRange(rng, 0.24, 0.36);
  double t2 = cuDemoRandRange(rng, 0.64, 0.78);
  double off1 = arc * cuDemoRandRange(rng, 0.70, 1.15);
  double off2 = arc * cuDemoRandRange(rng, 0.30, 0.85);
  CGPoint c1 = CGPointMake(start.x + dx * t1 + nx * off1, start.y + dy * t1 + ny * off1);
  CGPoint c2 = CGPointMake(start.x + dx * t2 + nx * off2, start.y + dy * t2 + ny * off2);
  NSMutableArray<NSDictionary *> *pts = [NSMutableArray arrayWithCapacity:(NSUInteger)frames];
  for(NSInteger i = 1; i <= frames; i++) {
    double u = (double)i / (double)frames;
    double s = u * u * u * (10.0 + u * (-15.0 + 6.0 * u));
    double om = 1.0 - s;
    double px = dest.x, py = dest.y;
    if(i < frames) {
      px = om*om*om*start.x + 3.0*om*om*s*c1.x + 3.0*om*s*s*c2.x + s*s*s*dest.x;
      py = om*om*om*start.y + 3.0*om*om*s*c1.y + 3.0*om*s*s*c2.y + s*s*s*dest.y;
      double jitter = sin(M_PI * u) * 0.4;
      px += cuDemoRandRange(rng, -jitter, jitter);
      py += cuDemoRandRange(rng, -jitter, jitter);
    }
    double waitMs = i < frames ? stepMs * cuDemoRandRange(rng, 0.88, 1.12) : 0.0;
    [pts addObject:@{@"x": @(px), @"y": @(py), @"wait_ms": @(waitMs)}];
  }
  return pts;
}
static NSArray<NSDictionary *> *cuDemoPlanScroll(int totalDxPx, int totalDyPx, uint64_t *rng) {
  if(totalDxPx == 0 && totalDyPx == 0) return @[];
  double mag = hypot((double)totalDxPx, (double)totalDyPx);
  NSInteger frames = MAX(14, MIN(32, (NSInteger)llround(12.0 + sqrt(mag) * 0.65)));
  NSMutableArray<NSDictionary *> *out = [NSMutableArray arrayWithCapacity:(NSUInteger)frames];
  int emittedX = 0, emittedY = 0;
  for(NSInteger i = 1; i <= frames; i++) {
    double u = (double)i / (double)frames;
    double progress = (i == frames) ? 1.0 : (1.0 - pow(1.0 - u, 2.6));
    int targetX = (i == frames) ? totalDxPx : (int)llround((double)totalDxPx * progress);
    int targetY = (i == frames) ? totalDyPx : (int)llround((double)totalDyPx * progress);
    int dx = targetX - emittedX;
    int dy = targetY - emittedY;
    emittedX += dx;
    emittedY += dy;
    double waitMs = i < frames ? cuDemoRandRange(rng, 10.0, 14.0) : 0.0;
    if(dx != 0 || dy != 0) {
      [out addObject:@{@"dx": @(dx), @"dy": @(dy), @"wait_ms": @(waitMs)}];
    }
  }
  return out;
}
static void cuDemoTypingDelays(NSString *chunk, NSString *prevChunk, NSUInteger idx, NSUInteger total, uint64_t *rng, double *outDwellMs, double *outPauseMs) {
  double dwell = idx >= 180 ? cuDemoRandRange(rng, 6.0, 12.0) : cuDemoRandRange(rng, 9.0, 20.0);
  double pause = 0.0;
  if(idx + 1 >= total) {
    pause = cuDemoRandRange(rng, 30.0, 55.0);
  } else {
    pause = cuDemoRandRange(rng, 32.0, 62.0);
    if(prevChunk && [chunk isEqualToString:prevChunk]) pause *= 0.78;
    unichar ch = chunk.length ? [chunk characterAtIndex:0] : 0;
    if(ch == '\n' || ch == '\r') {
      pause += cuDemoRandRange(rng, 65.0, 125.0);
    } else if(ch == ' ') {
      pause += cuDemoRandRange(rng, 14.0, 34.0);
      if(cuDemoRandUnit(rng) < 0.07) pause += cuDemoRandRange(rng, 50.0, 95.0);
    } else if(ch == '.' || ch == ',' || ch == ';' || ch == ':' || ch == '!' || ch == '?') {
      pause += cuDemoRandRange(rng, 36.0, 82.0);
    } else if((ch >= 'A' && ch <= 'Z') || (ch < 128 && strchr("!@#$%^&*()_+{}|:\"<>?~", (char)ch) != NULL)) {
      pause += cuDemoRandRange(rng, 10.0, 24.0);
    }
    if(idx >= 400) pause *= 0.35;
    else if(idx >= 180) pause *= 0.50;
  }
  if(outDwellMs) *outDwellMs = dwell;
  if(outPauseMs) *outPauseMs = pause;
}
static BOOL cuDemoShouldKeepVisible(NSString *bundleId, NSString *localizedName) {
  NSString *b = [bundleId isKindOfClass:NSString.class] ? [bundleId lowercaseString] : @"";
  NSString *n = [localizedName isKindOfClass:NSString.class] ? [localizedName lowercaseString] : @"";
  if([b isEqualToString:@"net.codewhale.computer-use"]) return YES;
  NSArray<NSString *> *bundleMatches = @[
    @"com.apple.quicktimeplayerx", @"com.apple.screencaptureui",
    @"com.obsproject", @"com.loom.", @"screenstudio", @"screenflow",
    @"camtasia", @"cleanshot", @"com.wulkano.kap", @"cc.ffitch.shottr",
    @"com.gingerbeardman.gifski", @"ecammlive", @"com.descript.", @"com.riverside"
  ];
  for(NSString *tok in bundleMatches) {
    if([b containsString:tok]) return YES;
  }
  NSArray<NSString *> *nameMatches = @[
    @"quicktime player", @"screenshot", @"obs studio", @"screen studio",
    @"screenflow", @"camtasia", @"cleanshot", @"shottr", @"gifski",
    @"ecamm live", @"descript", @"loom"
  ];
  for(NSString *tok in nameMatches) {
    if([n containsString:tok]) return YES;
  }
  if([n isEqualToString:@"obs"] || [n isEqualToString:@"kap"]) return YES;
  return NO;
}
static NSInteger cuDemoHideOtherApps(pid_t targetPid) {
  NSInteger hidden = 0;
  pid_t selfPid = getpid();
  BOOL trusted = AXIsProcessTrusted();
  for(NSRunningApplication *other in NSWorkspace.sharedWorkspace.runningApplications) {
    cuCheckCancelled();
    pid_t pid = other.processIdentifier;
    if(pid <= 0 || pid == targetPid || pid == selfPid || other.terminated || other.hidden) continue;
    if(other.activationPolicy != NSApplicationActivationPolicyRegular) continue;
    if(cuDemoShouldKeepVisible(other.bundleIdentifier, other.localizedName)) continue;
    BOOL didHide = NO;
    if(trusted) {
      AXUIElementRef axOther = AXUIElementCreateApplication(pid);
      if(axOther) {
        AXUIElementSetMessagingTimeout(axOther, 0.2);
        didHide = (AXUIElementSetAttributeValue(axOther, kAXHiddenAttribute, kCFBooleanTrue) == kAXErrorSuccess);
        CFRelease(axOther);
      }
    }
    if(!didHide) didHide = [other hide];
    if(didHide) hidden += 1;
  }
  return hidden;
}
static CGPoint cuCurrentCursorLocation(void) {
  CGEventRef ev = CGEventCreate(NULL);
  CGPoint p = ev ? CGEventGetLocation(ev) : CGPointZero;
  if(ev) CFRelease(ev);
  return p;
}
static CGEventType cuDragTypeForButton(CGMouseButton btn) {
  if(btn == kCGMouseButtonRight) return kCGEventRightMouseDragged;
  if(btn == kCGMouseButtonCenter) return kCGEventOtherMouseDragged;
  return kCGEventLeftMouseDragged;
}
static void cuHumanMoveTo(CGPoint dest, BOOL dragged, CGMouseButton btn, int64_t clickState, uint64_t *rng) {
  CGPoint start = cuCurrentCursorLocation();
  NSArray<NSDictionary *> *pts = cuDemoPlanMove(start, dest, dragged, rng);
  CGEventType evType = dragged ? cuDragTypeForButton(btn) : kCGEventMouseMoved;
  double prevX = start.x, prevY = start.y;
  for(NSDictionary *pt in pts) {
    cuCheckCancelled();
    double nx = [pt[@"x"] doubleValue], ny = [pt[@"y"] doubleValue];
    double waitMs = [pt[@"wait_ms"] doubleValue];
    CGPoint p = CGPointMake(nx, ny);
    CGEventRef e = CGEventCreateMouseEvent(NULL, evType, p, btn);
    if(e) {
      CGEventSetIntegerValueField(e, kCGMouseEventDeltaX, (int64_t)llround(nx - prevX));
      CGEventSetIntegerValueField(e, kCGMouseEventDeltaY, (int64_t)llround(ny - prevY));
      if(dragged) {
        CGEventSetIntegerValueField(e, kCGMouseEventClickState, clickState > 0 ? clickState : 1);
        CGEventSetIntegerValueField(e, kCGMouseEventButtonNumber, (int64_t)btn);
      }
      CGEventPost(kCGHIDEventTap, e);
      CFRelease(e);
    }
    prevX = nx;
    prevY = ny;
    if(waitMs > 0.0) cuDemoSleepMs(waitMs);
  }
}
static BOOL cuDemoStepsCollinear(NSArray<NSDictionary *> *steps, NSUInteger startIdx, NSUInteger endIdx) {
  if(endIdx <= startIdx + 1) return YES;
  double ax = [steps[startIdx][@"x"] doubleValue], ay = [steps[startIdx][@"y"] doubleValue];
  double bx = [steps[endIdx][@"x"] doubleValue], by = [steps[endIdx][@"y"] doubleValue];
  double len = hypot(bx - ax, by - ay);
  if(len < 1.0) return YES;
  for(NSUInteger k = startIdx + 1; k < endIdx; k++) {
    double px = [steps[k][@"x"] doubleValue], py = [steps[k][@"y"] doubleValue];
    double perp = fabs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / len;
    if(perp > 2.5) return NO;
  }
  return YES;
}
static NSDictionary *cuType(NSDictionary *args, NSRunningApplication *inputApp, id focused, BOOL simulated) {
  NSString *text=args[@"text"];
  if(![text isKindOfClass:NSString.class]) @throw [NSException exceptionWithName:@"text" reason:@"text must be a string" userInfo:nil];
  NSString *role=focused?attr((__bridge AXUIElementRef)focused,@"AXRole"):nil;
  BOOL background=!simulated && ![args[@"foreground_input"] boolValue];
  NSString *kind=background?cuEditorKind(inputApp.bundleIdentifier,focused):nil;
  // A newly opened workbook can show a selected cell while the window
  // itself still has keyboard focus. A window lease cannot confirm typing.
  BOOL excel=background && [inputApp.bundleIdentifier isEqual:@"com.microsoft.Excel"];
  if(excel && (!focused || [role isEqual:@"AXWindow"]))
    @throw [NSException exceptionWithName:@"focus" reason:@"editor_focus_unconfirmed: Excel has no focused control. Click the intended cell or field before typing. No input was sent." userInfo:nil];
  BOOL grid=excel && cuExcelGridElement(focused);
  NSDictionary *editor=nil;
  id recipient=focused;
  if(kind && !(editor=cuReadEditor(inputApp,focused,kind,nil,&recipient))) cuRefuseEditor();
  if(grid && (editor=cuReadEditor(inputApp,focused,@"excel-cell",nil,&recipient))) {
    kind=@"excel-cell";
    grid=NO;
  }
  BOOL secure=[role isEqual:@"AXSecureTextField"] || (focused && [attr((__bridge AXUIElementRef)focused,@"AXSubrole") isEqual:@"AXSecureTextField"]);
  NSString *before=nil;
  // A secure field's value is never read; it verifies as unverifiable.
  if(focused && !secure) before=cuEditorText(focused,recipient);
  if(focused && !cuTextRole(role) && !before && ![args[@"focus_lease"] boolValue])
    @throw [NSException exceptionWithName:@"focus" reason:[NSString stringWithFormat:@"focused element is a %@, not a text control — click or focus a text field first",role?:@"unknown element"] userInfo:nil];
  NSString *expected=nil;
  BOOL noCaret=NO;
  if(before && focused) {
    id range=attr((__bridge AXUIElementRef)recipient,@"AXSelectedTextRange"); CFRange selected;
    if(range && CFGetTypeID((__bridge CFTypeRef)range)==AXValueGetTypeID() && AXValueGetValue((__bridge AXValueRef)range,kAXValueCFRangeType,&selected)) {
      if(selected.location>=0 && selected.length>=0 && selected.location<=before.length && selected.length<=before.length-selected.location)
        expected=[before stringByReplacingCharactersInRange:NSMakeRange(selected.location,selected.length) withString:text];
      else noCaret=cuNoCaret(selected.location);
    }
  }
  BOOL demoMode=[args[@"demo_mode"] boolValue];
  BOOL semantic=background && !grid && focused==recipient && !demoMode && !noCaret && focused && ![args[@"delivery"] isEqual:@"events"] && cuSettable((__bridge AXUIElementRef)focused,@"AXSelectedText")
    && !axHasWebAncestor((__bridge AXUIElementRef)focused);
  if(semantic) {
    cuCheckCancelled();
    if(editor && ![editor isEqual:cuLiveEditor(inputApp,focused,kind,nil)]) cuRefuseEditor();
    AXError error=AXUIElementSetAttributeValue((__bridge AXUIElementRef)focused,kAXSelectedTextAttribute,(__bridge CFStringRef)text);
    if(error!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"accessibility text insertion failed: %d; observe before retrying; no keyboard fallback was sent",error] userInfo:nil];
  }
  // One grapheme per event, the way a keyboard delivers them. Batching
  // several into one CGEventKeyboardSetUnicodeString is faster but Electron
  // apps coalesce the pending payload and keep only the final batch, so a
  // typed string silently arrives truncated to its tail.
  //
  cuBgLease lease = {0};
  BOOL leasing = NO;
  if(editor && !semantic) {
    if(![editor isEqual:cuEditorLease(inputApp,focused,kind,args,&lease)]) cuRefuseEditor();
    leasing=YES;
  } else if(background && !semantic && (focused || [args[@"focus_lease"] boolValue])) {
    uint32_t typeWin = 0;
    CGRect typeFrame = CGRectZero;
    BOOL haveWin = NO;
    if(focused && cuResolveBgPointer()) {
      haveWin = cuElementWindow(focused, inputApp.processIdentifier, &typeWin, nil, nil)
        && cuWindowInfoForNumber(typeWin, &typeFrame, nil);
    }
    if(!haveWin && cuResolveBgPointer()) {
      haveWin = cuFallbackInputWindowForPid(inputApp.processIdentifier, &typeWin, &typeFrame, nil);
    }
    if(!haveWin) {
      if(focused)
        @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:@"window-routed text requires the target's exact input window; observe again; no text was sent" userInfo:nil];
    } else {
      NSString *why = nil;
      leasing = cuBgLeaseBegin(inputApp, typeWin, YES, args, &lease, &why);
      if(!leasing) @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:why userInfo:nil];
      if(focused && (args[@"target"] || cuTextRole(role)) && !cuFocusTextTarget(focused,args))
        @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: text target could not be focused in its window; no text was sent" userInfo:nil];
      if(focused && args[@"target"]) cuValidateElementIdentity((__bridge AXUIElementRef)focused,args[@"target"]);
    }
  }
  // Foreground keystrokes share the user's keyboard: wait for a hardware-
  // input gap once before the stream, not per grapheme — the stream itself
  // is already paced like a fast typist.
  double yieldMs=(!simulated && !semantic && [args[@"foreground_input"] boolValue]) ? cuYieldToUser(args) : 0;
  if(!simulated && !semantic && [args[@"foreground_input"] boolValue] && [args[@"activate_if_needed"] boolValue]) {
    cuActivateForForeground(inputApp);
  }
  uint64_t demoRng = cuDemoSeed();
  NSUInteger demoTotal = 0;
  if(demoMode && !semantic && !simulated) {
    for(NSUInteger j = 0; j < text.length; ) {
      NSRange r = [text rangeOfComposedCharacterSequencesForRange:NSMakeRange(j, 1)];
      j = NSMaxRange(r);
      demoTotal += 1;
    }
    cuDemoSleepMs(cuDemoRandRange(&demoRng, 55.0, 105.0));
  }
  NSString *prevChunk = nil;
  if(editor && !semantic && ![editor isEqual:cuLiveEditor(inputApp,focused,kind,nil)]) cuRefuseEditor();
  uint32_t gridWindow=0;
  pid_t gridOwner=0;
  if(grid && (!leasing || lease.postPid!=inputApp.processIdentifier || ![focused isEqual:cuFocusedElement(lease.postPid)] ||
              cuAXWindowNumber((__bridge AXUIElementRef)focused,&gridWindow)!=kAXErrorSuccess || gridWindow!=lease.postWin ||
              !cuWindowRecord(gridWindow,nil,&gridOwner,YES) || gridOwner!=lease.postPid ||
              !cuAppKeyWindowIs(lease.postPid,lease.postWin))) cuRefuseEditor();
  NSUInteger demoIdx = 0;
  NSString *heldChunk = nil;
  BOOL heldFg = NO;
  BOOL heldLeasing = NO;
  BOOL interrupted=NO;
  NSUInteger sent=0;
  @try {
    for(NSUInteger i=0;!semantic && i<text.length && !cuCancelled;) {
      if([args[@"foreground_input"] boolValue]) cuRequireForeground(inputApp);
      cuCheckCancelled();
      if(i && (kind || grid)) {
        id active=cuFocusedElement(inputApp.processIdentifier);
        NSDictionary *live=cuLiveEditor(inputApp,active,kind?:@"excel-cell",nil);
        for(int waited=0;(grid || [kind isEqual:@"excel-cell"]) && !live && waited<120;waited+=10) {
          cuCheckCancelled();
          usleep(10000);
          active=cuFocusedElement(inputApp.processIdentifier);
          live=cuLiveEditor(inputApp,active,@"excel-cell",nil);
        }
        if(!cuSameEditor(live,editor,&lease)) {
          interrupted=YES;
          break;
        }
        editor=live;
      }
      NSRange range=[text rangeOfComposedCharacterSequencesForRange:NSMakeRange(i,1)];
      NSString *chunk=[text substringWithRange:range];
      double dwellMs = 0.0, pauseMs = 0.0;
      if(demoMode && !simulated) cuDemoTypingDelays(chunk, prevChunk, demoIdx, demoTotal, &demoRng, &dwellMs, &pauseMs);
      if(!simulated) for(int down=1;down>=0;down--) {
        CGEventRef event=textEvent(chunk,down);
        if([args[@"foreground_input"] boolValue]) CGEventPost(kCGHIDEventTap,event);
        else if(leasing) cuPostEventRecord(&lease, event, 3);
        else CGEventPostToPid(inputApp.processIdentifier,event);
        CFRelease(event);
        if(down == 1) {
          heldChunk = chunk;
          heldFg = [args[@"foreground_input"] boolValue];
          heldLeasing = leasing;
          if(demoMode) cuDemoSleepMs(dwellMs);
        } else {
          heldChunk = nil;
        }
      }
      prevChunk = chunk;
      demoIdx += 1;
      i=NSMaxRange(range);
      sent=i;
      if(demoMode && !simulated) cuDemoSleepMs(pauseMs);
      else if(!simulated && i<text.length) usleep(1500);
    }
  } @finally {
    if(heldChunk) {
      CGEventRef upEvent = textEvent(heldChunk, NO);
      if(upEvent) {
        if(heldFg) CGEventPost(kCGHIDEventTap, upEvent);
        else if(heldLeasing) cuPostEventRecord(&lease, upEvent, 3);
        else if(inputApp && !inputApp.terminated) CGEventPostToPid(inputApp.processIdentifier, upEvent);
        CFRelease(upEvent);
      }
    }
  }
  if(cuCancelled) @throw [NSException exceptionWithName:@"cancelled" reason:@"computer request cancelled" userInfo:nil];
  NSString *after=nil;
  BOOL verified=NO;
  if(interrupted) {
    verified=NO;
  } else if((grid || [kind isEqual:@"excel-cell"]) && !secure) {
    for(int attempt=0;attempt<9;attempt++) {
      if(attempt) usleep(10000);
      cuCheckCancelled();
      id active=cuFocusedElement(inputApp.processIdentifier);
      id control=nil;
      NSDictionary *live=cuReadEditor(inputApp,active,@"excel-cell",nil,&control);
      if(cuSameEditor(live,editor,leasing?&lease:NULL) &&
         [cuEditorText(active,control) isEqual:grid?text:expected]) {
        editor=live;
        verified=YES;
        role=@"AXTextArea";
        break;
      }
    }
  } else if(focused && !secure) {
#ifdef CU_TEST
    if(simulated) { NSString *s=((NSMutableDictionary *)focused)[@"after"]; if(s) ((NSMutableDictionary *)focused)[@"AXValue"]=s; }
#endif
    after=cuEditorText(focused,recipient);
    verified=expected?[after isEqual:expected]:cuTypeVerified(before,after,text);
    if(!verified && !semantic && !simulated && (expected || before)) {
      for(int waited=0; !verified && waited<80; waited+=10) {
        cuCheckCancelled();
        usleep(10000);
        after=cuEditorText(focused,recipient);
        verified=expected?[after isEqual:expected]:cuTypeVerified(before,after,text);
      }
    }
  }
  if([kind isEqual:@"finder-rename"] && (!expected || ![editor isEqual:cuLiveEditor(inputApp,focused,kind,nil)])) verified=NO;
  if(verified && (grid || kind)) {
    editor=cuBoundEditor(editor,grid?text:expected);
    verified=editor!=nil;
  }
  NSMutableDictionary *receipt=[@{@"action_sent":@YES,@"chars":@(text.length),@"strategy":semantic?@"a11y-selected-text":@"unicode-events",
                                  @"keyboard_delivery":semantic?@"accessibility":[args[@"foreground_input"] boolValue]?@"foreground-guarded":leasing?@"window-routed":@"process",
                                  @"verified":@(verified),@"focused_role":role?:[NSNull null]} mutableCopy];
  if(leasing) receipt[@"window_focused"]=@YES;
  if(grid || kind) {
    receipt[@"verification_scope"]=@"editor-value";
    if(verified) receipt[@"editor"]=editor;
    if(interrupted) {
      receipt[@"interrupted"]=@YES;
      receipt[@"chars"]=@(sent);
    }
  }
  if(demoMode) receipt[@"demo_mode"]=@YES;
  if(yieldMs>0) receipt[@"yield_ms"]=@(round(yieldMs));
  if(!verified) receipt[@"verification_required"]=@"screenshot";
  return receipt;
}
static NSDictionary *cuReplaceWebText(NSDictionary *args, NSRunningApplication *app, id element) {
  cuRequireFocusControl(args);
  NSString *role = attr((__bridge AXUIElementRef)element,@"AXRole");
  NSString *value = args[@"value"];
  if(![@[@"AXTextField",@"AXTextArea",@"AXComboBox",@"AXSearchField"] containsObject:role] || [attr((__bridge AXUIElementRef)element,@"AXSubrole") isEqual:@"AXSecureTextField"] || ![value isKindOfClass:NSString.class])
    @throw [NSException exceptionWithName:@"value" reason:@"literal web replacement requires an ordinary text field and a string; no write was sent" userInfo:nil];
  if(![role isEqual:@"AXTextArea"] && [value rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound)
    @throw [NSException exceptionWithName:@"value" reason:@"this single-line control cannot preserve line breaks; no write was sent" userInfo:nil];
  uint32_t number = 0;
  CGRect frame = CGRectZero;
  if(!cuResolveBgPointer() || !cuElementWindow(element,app.processIdentifier,&number,nil,nil) || !cuWindowInfoForNumber(number,&frame,nil))
    @throw [NSException exceptionWithName:@"window" reason:@"explicit text target has no input window; observe again; no write was sent" userInfo:nil];
  NSPasteboard *board = NSPasteboard.generalPasteboard;
  NSInteger originalCount = board.changeCount;
  NSMutableArray *saved = [NSMutableArray array];
  for(NSPasteboardItem *item in board.pasteboardItems) {
    NSPasteboardItem *copy = [NSPasteboardItem new];
    for(NSPasteboardType type in item.types) {
      NSData *data = [item dataForType:type];
      if(!data || ![copy setData:data forType:type]) @throw [NSException exceptionWithName:@"clipboard" reason:@"clipboard could not be preserved; no write was sent" userInfo:nil];
    }
    [saved addObject:copy];
  }
  cuBgLease lease = {0};
  NSString *why = nil;
  if(!cuBgLeaseBegin(app,number,YES,args,&lease,&why)) @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:why userInfo:nil];
  BOOL sent = NO, clipboardRestored = YES;
  NSInteger ownedCount = -1;
  NSMutableDictionary *receipt = [@{@"action_sent":@NO,@"verified":@NO,@"strategy":@"window-paste-replace",@"front_lease":@NO,@"role":role,@"window":@{@"id":@(lease.postWin)}} mutableCopy];
  @try {
    cuCheckCancelled();
    cuValidateElementIdentity((__bridge AXUIElementRef)element,args[@"target"]);
    if(board.changeCount != originalCount) @throw [NSException exceptionWithName:@"clipboard" reason:@"clipboard changed before replacement; no text was sent" userInfo:nil];
    sent = YES;
    id textRecipient=cuFocusTextTarget(element,args);
    if(!textRecipient) @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: explicit text target did not acquire focus; no text was sent" userInfo:nil];
    if(board.changeCount != originalCount) @throw [NSException exceptionWithName:@"clipboard" reason:@"clipboard changed before replacement; no text was sent" userInfo:nil];
    ownedCount = [board clearContents];
    BOOL prepared = [board setString:value forType:NSPasteboardTypeString];
    ownedCount = board.changeCount;
    if(!prepared) @throw [NSException exceptionWithName:@"clipboard" reason:@"literal text could not be prepared" userInfo:nil];
    cuWindowChord(&lease,cuLayoutKey(@"a",0,kCGEventFlagMaskCommand),kCGEventFlagMaskCommand);
    cuCheckCancelled();
    cuValidateElementIdentity((__bridge AXUIElementRef)element,args[@"target"]);
    if(![attr((__bridge AXUIElementRef)textRecipient,@"AXFocused") boolValue]) @throw [NSException exceptionWithName:@"focus" reason:@"text target lost focus before paste" userInfo:nil];
    if(board.changeCount != ownedCount) @throw [NSException exceptionWithName:@"clipboard" reason:@"clipboard changed before paste; no paste was sent" userInfo:nil];
    cuWindowChord(&lease,cuLayoutKey(@"v",9,kCGEventFlagMaskCommand),kCGEventFlagMaskCommand);
    NSUInteger stable = 0;
    for(int attempt = 0; attempt < 15; attempt++) {
      usleep(80000);
      cuCheckCancelled();
      id fresh = cuResolvePathTarget(app.processIdentifier,args[@"target"]);
      if(!fresh || !CFEqual((__bridge CFTypeRef)fresh,(__bridge CFTypeRef)element)) @throw [NSException exceptionWithName:@"stale" reason:@"text target changed after delivery" userInfo:nil];
      cuValidateElementIdentity((__bridge AXUIElementRef)fresh,args[@"target"]);
      id after = attr((__bridge AXUIElementRef)fresh,@"AXValue");
      receipt[@"after"] = after ?: NSNull.null;
      stable = [after isEqual:value] ? stable + 1 : 0;
      if(stable >= 3) { receipt[@"verified"] = @YES; break; }
    }
  } @catch(NSException *error) {
    receipt[@"error"] = error.reason ?: @"text replacement did not complete";
  } @finally {
    if(ownedCount >= 0) {
      clipboardRestored = board.changeCount == ownedCount;
      if(clipboardRestored) { [board clearContents]; if(saved.count) clipboardRestored = [board writeObjects:saved]; }
    }
  }
  receipt[@"action_sent"] = @(sent);
  receipt[@"clipboard_restored"] = @(clipboardRestored);
  if(![receipt[@"verified"] boolValue]) { receipt[@"outcome_unknown"] = @(sent); receipt[@"verification_required"] = @"observation"; }
  return receipt;
}
static BOOL cuIsAgentCursorWindow(NSDictionary *w) {
  NSString *bid=nil;
#ifdef CU_TEST
  if([w[@"test_bundle_id"] isKindOfClass:NSString.class]) bid=w[@"test_bundle_id"];
#endif
  if(!bid) {
    pid_t owner=[w[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    NSRunningApplication *app=owner>0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:owner] : nil;
    bid=app.bundleIdentifier;
  }
  if(![bid isEqual:@"net.codewhale.computer-use"]) return NO;
  NSString *title=w[(__bridge NSString *)kCGWindowName];
  if([title isKindOfClass:NSString.class] && ([title isEqual:@"Codewhale agent cursor"] || [title isEqual:@"Agent cursor"])) return YES;
  return [w[(__bridge NSString *)kCGWindowLayer] intValue] >= kCGScreenSaverWindowLevel;
}
static NSDictionary *windowAtPoint(NSArray *windows, CGPoint p) {
    NSMutableArray *skipped=[NSMutableArray array];
    for(NSDictionary *w in windows) {
      CGRect b;
      if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds],&b)) continue;
      if(!CGRectContainsPoint(b,p)) continue;
      pid_t owner=[w[(__bridge NSString *)kCGWindowOwnerPID] intValue];
      NSString *name=w[(__bridge NSString *)kCGWindowOwnerName]?:@"";
      NSNumber *alpha=w[(__bridge NSString *)kCGWindowAlpha], *layer=w[(__bridge NSString *)kCGWindowLayer]?:@0;
      if(alpha && [alpha doubleValue]<=0) { [skipped addObject:@{@"owner":name,@"why":@"transparent"}]; continue; }
      if(cuIsAgentCursorWindow(w)) { [skipped addObject:@{@"owner":name,@"why":@"agent_cursor"}]; continue; }
      if(cuIsSharingIndicatorWindow(w)) { [skipped addObject:@{@"owner":name,@"why":@"sharing_indicator"}]; continue; }
      return @{@"found":@YES,@"owner_pid":@(owner),@"owner_name":name,
               @"window_id":w[(__bridge NSString *)kCGWindowNumber]?:@0,@"layer":layer,
               @"skipped":skipped};
    }
    return @{@"found":@NO,@"skipped":skipped};
}
static NSArray *cuHidPointerSteps(NSDictionary *args) {
  NSArray *steps=args[@"steps"];
  if(![steps isKindOfClass:NSArray.class] || !steps.count || steps.count>400)
    @throw [NSException exceptionWithName:@"args" reason:@"hid_pointer needs 1..400 steps" userInfo:nil];
  for(id raw in steps) {
    if(![raw isKindOfClass:NSDictionary.class])
      @throw [NSException exceptionWithName:@"args" reason:@"hid_pointer steps must be objects" userInfo:nil];
    NSDictionary *step=raw;
    if(![step[@"x"] isKindOfClass:NSNumber.class] || ![step[@"y"] isKindOfClass:NSNumber.class]
       || !isfinite([step[@"x"] doubleValue]) || !isfinite([step[@"y"] doubleValue]))
      @throw [NSException exceptionWithName:@"args" reason:@"hid_pointer step requires finite x and y" userInfo:nil];
    if(step[@"scroll"] != nil) {
      NSArray *d=step[@"scroll"];
      if(![d isKindOfClass:NSArray.class] || d.count<2 || ![d[0] isKindOfClass:NSNumber.class] || ![d[1] isKindOfClass:NSNumber.class])
        @throw [NSException exceptionWithName:@"args" reason:@"hid_pointer scroll must be [dx, dy]" userInfo:nil];
    }
  }
  return steps;
}
static NSDictionary *cuHidPointer(NSRunningApplication *inputApp, NSDictionary *args) {
  cuRequireLease(args);
  NSArray *steps=cuHidPointerSteps(args);
  double yieldMs=cuYieldToUser(args);
  if(inputApp && [args[@"activate"] boolValue]) cuActivateForForeground(inputApp);
  NSArray *onScreen=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
  for(NSDictionary *step in steps) {
    NSDictionary *hit=windowAtPoint(onScreen,CGPointMake([step[@"x"] doubleValue],[step[@"y"] doubleValue]));
    if([hit[@"found"] boolValue]) {
      NSRunningApplication *owner=[NSRunningApplication runningApplicationWithProcessIdentifier:[hit[@"owner_pid"] intValue]];
      if([owner.bundleIdentifier isEqual:@"net.codewhale.computer-use"])
        @throw [NSException exceptionWithName:@"protected" reason:@"Computer Use safety controls belong to the user." userInfo:nil];
    }
  }
  BOOL demoMode=[args[@"demo_mode"] boolValue];
  uint64_t demoRng = cuDemoSeed();
  int heldType=0, heldButton=0;
  CGPoint heldPoint=CGPointZero;
  @try {
    for(NSUInteger idx=0; idx<steps.count; idx++) {
      cuCheckCancelled();
      NSDictionary *step=steps[idx];
      CGPoint p=CGPointMake([step[@"x"] doubleValue],[step[@"y"] doubleValue]);
      if([step[@"scroll"] isKindOfClass:NSArray.class]) {
        if(demoMode) {
          int totalDxPx = 0, totalDyPx = 0;
          NSUInteger endIdx = idx;
          while(endIdx < steps.count && [steps[endIdx][@"scroll"] isKindOfClass:NSArray.class]) {
            double sx = [steps[endIdx][@"x"] doubleValue], sy = [steps[endIdx][@"y"] doubleValue];
            if(endIdx > idx && hypot(sx - p.x, sy - p.y) > 4.0) break;
            NSArray *sd = steps[endIdx][@"scroll"];
            if(sd.count >= 2) {
              totalDxPx += [sd[0] intValue] * 40;
              totalDyPx += [sd[1] intValue] * 40;
            }
            endIdx += 1;
          }
          idx = endIdx - 1;
          CGPoint cur = cuCurrentCursorLocation();
          if(hypot(p.x - cur.x, p.y - cur.y) > 2.5) {
            cuHumanMoveTo(p, NO, kCGMouseButtonLeft, 0, &demoRng);
          }
          cuDemoSleepMs(cuDemoRandRange(&demoRng, 35.0, 65.0));
          NSArray<NSDictionary *> *scrollFrames = cuDemoPlanScroll(totalDxPx, totalDyPx, &demoRng);
          for(NSDictionary *sf in scrollFrames) {
            cuCheckCancelled();
            CGEventRef wheel=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,[sf[@"dy"] intValue],[sf[@"dx"] intValue]);
            if(!wheel) @throw [NSException exceptionWithName:@"event" reason:@"could not create scroll event" userInfo:nil];
            CGEventSetIntegerValueField(wheel, kCGScrollWheelEventIsContinuous, 1);
            CGEventPost(kCGHIDEventTap,wheel);
            CFRelease(wheel);
            double wms = [sf[@"wait_ms"] doubleValue];
            if(wms > 0.0) cuDemoSleepMs(wms);
          }
          cuDemoSleepMs(cuDemoRandRange(&demoRng, 35.0, 65.0));
          continue;
        }
        NSArray *d=step[@"scroll"];
        CGEventRef move=CGEventCreateMouseEvent(NULL,kCGEventMouseMoved,p,kCGMouseButtonLeft);
        if(move) { CGEventPost(kCGHIDEventTap,move); CFRelease(move); }
        CGEventRef wheel=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,[d[1] intValue]*40,[d[0] intValue]*40);
        if(!wheel) @throw [NSException exceptionWithName:@"event" reason:@"could not create scroll event" userInfo:nil];
        CGEventPost(kCGHIDEventTap,wheel); CFRelease(wheel);
      } else {
        int type=[step[@"type"] intValue], button=[step[@"button"] intValue];
        int64_t clickState=[step[@"clickState"] longLongValue];
        if(demoMode) {
          if(type==kCGEventMouseMoved) {
            cuHumanMoveTo(p, NO, (CGMouseButton)button, 0, &demoRng);
            heldPoint=p;
            continue;
          }
          if(type==kCGEventLeftMouseDragged || type==kCGEventRightMouseDragged || type==kCGEventOtherMouseDragged) {
            NSUInteger endIdx = idx;
            while(endIdx + 1 < steps.count && steps[endIdx + 1][@"scroll"] == nil
                  && [steps[endIdx + 1][@"type"] intValue] == type
                  && [steps[endIdx + 1][@"button"] intValue] == button) {
              endIdx += 1;
            }
            if(cuDemoStepsCollinear(steps, idx, endIdx)) {
              CGPoint dest = CGPointMake([steps[endIdx][@"x"] doubleValue], [steps[endIdx][@"y"] doubleValue]);
              cuHumanMoveTo(dest, YES, (CGMouseButton)button, clickState, &demoRng);
              heldPoint = dest;
            } else {
              for(NSUInteger k = idx; k <= endIdx; k++) {
                CGPoint wp = CGPointMake([steps[k][@"x"] doubleValue], [steps[k][@"y"] doubleValue]);
                cuHumanMoveTo(wp, YES, (CGMouseButton)button, clickState, &demoRng);
                heldPoint = wp;
              }
            }
            idx = endIdx;
            cuDemoSleepMs(cuDemoRandRange(&demoRng, 45.0, 80.0));
            continue;
          }
          BOOL isDown = (type==kCGEventLeftMouseDown || type==kCGEventRightMouseDown || type==kCGEventOtherMouseDown);
          BOOL isUp = (type==kCGEventLeftMouseUp || type==kCGEventRightMouseUp || type==kCGEventOtherMouseUp);
          if(isDown) {
            CGPoint cur = cuCurrentCursorLocation();
            if(hypot(p.x - cur.x, p.y - cur.y) > 2.0) {
              cuHumanMoveTo(p, NO, (CGMouseButton)button, 0, &demoRng);
            }
            if(clickState <= 1) cuDemoSleepMs(cuDemoRandRange(&demoRng, 45.0, 85.0));
          }
          CGEventRef e=CGEventCreateMouseEvent(NULL,(CGEventType)type,p,(CGMouseButton)button);
          if(!e) @throw [NSException exceptionWithName:@"event" reason:@"could not create pointer event" userInfo:nil];
          CGEventSetIntegerValueField(e,kCGMouseEventClickState,clickState);
          CGEventSetIntegerValueField(e,kCGMouseEventButtonNumber,button);
          if(isDown) { heldType=type; heldButton=button; }
          heldPoint=p;
          CGEventPost(kCGHIDEventTap,e);
          if((heldType==kCGEventLeftMouseDown && type==kCGEventLeftMouseUp)
             || (heldType==kCGEventRightMouseDown && type==kCGEventRightMouseUp)
             || (heldType==kCGEventOtherMouseDown && type==kCGEventOtherMouseUp)) heldType=0;
          CFRelease(e);
          NSDictionary *nextStep = (idx + 1 < steps.count) ? steps[idx + 1] : nil;
          int nextType = nextStep && nextStep[@"scroll"] == nil ? [nextStep[@"type"] intValue] : -1;
          if(isDown) {
            BOOL nextDrag = (nextType==kCGEventLeftMouseDragged || nextType==kCGEventRightMouseDragged || nextType==kCGEventOtherMouseDragged);
            cuDemoSleepMs(nextDrag ? cuDemoRandRange(&demoRng, 65.0, 105.0) : cuDemoRandRange(&demoRng, 55.0, 90.0));
          } else if(isUp) {
            BOOL nextDown = (nextType==kCGEventLeftMouseDown || nextType==kCGEventRightMouseDown || nextType==kCGEventOtherMouseDown);
            cuDemoSleepMs(nextDown ? cuDemoRandRange(&demoRng, 65.0, 100.0) : cuDemoRandRange(&demoRng, 35.0, 65.0));
          }
          continue;
        }
        CGEventRef e=CGEventCreateMouseEvent(NULL,(CGEventType)type,p,(CGMouseButton)button);
        if(!e) @throw [NSException exceptionWithName:@"event" reason:@"could not create pointer event" userInfo:nil];
        CGEventSetIntegerValueField(e,kCGMouseEventClickState,clickState);
        CGEventSetIntegerValueField(e,kCGMouseEventButtonNumber,button);
        if(type==kCGEventLeftMouseDown || type==kCGEventRightMouseDown || type==kCGEventOtherMouseDown) { heldType=type; heldButton=button; }
        heldPoint=p;
        CGEventPost(kCGHIDEventTap,e);
        if((heldType==kCGEventLeftMouseDown && type==kCGEventLeftMouseUp)
           || (heldType==kCGEventRightMouseDown && type==kCGEventRightMouseUp)
           || (heldType==kCGEventOtherMouseDown && type==kCGEventOtherMouseUp)) heldType=0;
        CFRelease(e);
      }
      usleep((useconds_t)MAX(1,MIN(250,[step[@"delayMs"] intValue] ?: 20))*1000);
    }
  } @finally {
    if(heldType) {
      CGEventType up=heldType==kCGEventLeftMouseDown?kCGEventLeftMouseUp:heldType==kCGEventRightMouseDown?kCGEventRightMouseUp:kCGEventOtherMouseUp;
      CGPoint releasePt = demoMode ? cuCurrentCursorLocation() : heldPoint;
      CGEventRef release=CGEventCreateMouseEvent(NULL,up,releasePt,(CGMouseButton)heldButton);
      if(release) { CGEventSetIntegerValueField(release,kCGMouseEventButtonNumber,heldButton); CGEventPost(kCGHIDEventTap,release); CFRelease(release); }
    }
  }
  NSMutableDictionary *receipt=[@{@"action_sent":@YES,@"strategy":demoMode?@"hid-demo":@"hid-fallback",@"pointer_moved":@YES,@"front_lease":@NO} mutableCopy];
  if(demoMode) receipt[@"demo_mode"]=@YES;
  if(yieldMs>0) receipt[@"yield_ms"]=@(round(yieldMs));
  return receipt;
}

static BOOL cuPointCovered(NSArray *windows, CGPoint p, pid_t target, NSArray *ownPids) {
  if(target<=0) return NO;
  for(NSDictionary *w in windows) {
    CGRect b;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds],&b) || !CGRectContainsPoint(b,p)) continue;
    NSNumber *owner=w[(__bridge NSString *)kCGWindowOwnerPID], *alpha=w[(__bridge NSString *)kCGWindowAlpha];
    if((alpha && [alpha doubleValue]<=0) || [ownPids containsObject:owner?:@0] || [w[(__bridge NSString *)kCGWindowLayer] intValue]>=kCGDockWindowLevel || cuIsSharingIndicatorWindow(w)) continue;
    return [owner intValue]!=target;
  }
  return NO;
}

static NSDictionary *cuEmitAgentPointer(NSDictionary *agentPointer, NSRunningApplication *inputApp, NSDictionary *args) {
  if(!AXIsProcessTrusted() || ![agentPointer isKindOfClass:NSDictionary.class]
     || ![agentPointer[@"x"] isKindOfClass:NSNumber.class] || ![agentPointer[@"y"] isKindOfClass:NSNumber.class]) return @{@"shown":@NO};
  NSArray *cuApps=[NSRunningApplication runningApplicationsWithBundleIdentifier:@"net.codewhale.computer-use"];
  if(!cuApps.count) return @{@"shown":@NO};
  CGPoint ap=CGPointMake([agentPointer[@"x"] doubleValue],[agentPointer[@"y"] doubleValue]);
  BOOL inContainer=cuContainerContainsPoint(ap);
  BOOL demoMode=[agentPointer[@"demo_mode"] boolValue];
  pid_t targetPid=inputApp ? inputApp.processIdentifier : resolve(args[@"input_app_ref"]).processIdentifier;
  double glide=inContainer ? 0 : MIN(MAX([agentPointer[@"glide_ms"] doubleValue],0),600);
  BOOL covered=NO;
  if(!inContainer && !demoMode) {
    NSArray *ownPids=[cuApps valueForKey:@"processIdentifier"];
    NSArray *onScreen=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
    covered=cuPointCovered(onScreen,ap,targetPid,ownPids);
  }
  NSMutableDictionary *cursorInfo=[@{@"x":agentPointer[@"x"],@"y":agentPointer[@"y"],@"click":@([agentPointer[@"click"] boolValue] && (!covered || inContainer)),@"covered":@(covered),@"in_container":@(inContainer),@"pid":@(targetPid),@"glide_ms":@(glide)} mutableCopy];
  for(NSString *extraKey in @[@"clicks",@"kind",@"from_x",@"from_y",@"scroll_dx",@"scroll_dy",@"demo_mode"]) {
    id extraVal=agentPointer[extraKey];
    if([extraVal isKindOfClass:NSNumber.class] || [extraVal isKindOfClass:NSString.class]) cursorInfo[extraKey]=extraVal;
  }
  [[NSDistributedNotificationCenter defaultCenter] postNotificationName:@"net.codewhale.computer-use.agent-cursor" object:nil userInfo:cursorInfo deliverImmediately:YES];
  return @{@"shown":@YES,@"glide_ms":@(glide),@"covered":@(covered)};
}

static id execute(NSDictionary *p) {
  NSString *tool=p[@"tool"]; NSDictionary *args=p[@"args"]?:@{};
  if([@[@"pointer_sequence",@"release_input"] containsObject:tool])
    @throw [NSException exceptionWithName:@"real_pointer_refused" reason:@"real_pointer_refused: legacy pointer_sequence is unsupported; use bg_pointer or hid_pointer" userInfo:nil];
  if([@[@"bg_key",@"bg_pointer",@"hid_pointer"] containsObject:tool]) cuRequireLease(args);
  if([tool isEqual:@"hid_pointer"]) cuHidPointerSteps(args);
  cuOwnerPipe=[args[@"owner_pipe"] boolValue];
  if([tool isEqual:@"agent_cursor"]) {
    if(![args[@"hide"] boolValue] && [args[@"x"] isKindOfClass:NSNumber.class] && [args[@"y"] isKindOfClass:NSNumber.class]) {
      return cuEmitAgentPointer(args, nil, args);
    }
    [[NSDistributedNotificationCenter defaultCenter] postNotificationName:@"net.codewhale.computer-use.agent-cursor" object:nil userInfo:@{@"hide":@YES} deliverImmediately:YES];
    return @{@"hidden":@YES};
  }
  BOOL mutates=[@[@"type",@"key_event",@"bg_key",@"mouse_event",@"scroll",@"bg_pointer",@"hid_pointer",@"set_value",@"focus_element",@"select_text",@"perform_action",@"click_element",@"scroll_element",@"invoke_menu"] containsObject:tool]
    || ([tool isEqual:@"hit_test"] && [args[@"perform"] boolValue])
    || ([tool isEqual:@"app_info"] && [args[@"activate"] boolValue]);
  if([tool isEqual:@"key_event"] && ![args[@"down"] boolValue] && [args[@"owned_release"] boolValue]) {
    if(!AXIsProcessTrusted()) @throw [NSException exceptionWithName:@"permission" reason:@"Accessibility permission is missing" userInfo:nil];
    cuLockInput();
    // Release a confirmed/ambiguous press even if its original app has exited.
    return cuPostKey(args,[args[@"input_app_ref"][@"pid"] intValue]);
  }
  if([@[@"key_event",@"bg_key",@"key_layout"] containsObject:tool]) args=cuKeyForCharacter(args);
  if([tool isEqual:@"key_layout"]) return @{@"code":args[@"code"]?:NSNull.null,@"flags":args[@"flags"]?:@0};
  cuCheckCancelled();
  if([tool isEqual:@"input_capabilities"]) return @{@"pid_input":@1,@"agent_cursor":@1,@"agent":@1,@"screen_lock_check":@1,@"input_lease":@1,@"owner_pipe":@YES,@"record_owner_pipe":@1,@"window_ocr":@1,@"element_identity":@1,@"background_actions":@1,@"background_focus_guard":@1,@"focus_lease":@1,@"focused_control":@1,@"window_record":@(cuResolveBgPointer()?1:0),@"hid_pointer":@1,@"input_owner":@1,@"observed_window_input":@1,@"targeted_keys":@1,@"window_text_input":@1,@"literal_text_replace":@1,@"pointer_context":@1,@"pointer_owner_validation":@1,@"menu_path":@1,@"container":@1,@"virtual_display":@(NSClassFromString(@"CGVirtualDisplay")!=nil?1:0),@"window_stream":@1};
  if([tool isEqual:@"front_lease_watchdog"]) {
    long long remaining = [args[@"deadline"] longLongValue] - (long long)([NSDate new].timeIntervalSince1970 * 1000);
    if(remaining > 0 && remaining < 30000) usleep((useconds_t)remaining * 1000);
    NSData *data = [NSData dataWithContentsOfFile:cuFrontLeaseFile()];
    NSDictionary *held = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if([held isKindOfClass:NSDictionary.class] && [held[@"token"] isEqual:args[@"token"]]) cuFrontLeaseRestoreIfHeld();
    return @{@"ok":@YES};
  }
  if([tool isEqual:@"record"]) return cuRecord(args);
  if([tool isEqual:@"recognize_text"]) return cuRecognizeText(args[@"file"]);
  if([tool isEqual:@"prepare_text_recognition"]) return cuPrepareTextRecognition();
#ifdef CU_TEST
  if([tool isEqual:@"inspect_focus_control"]) { cuRequireLease(args); return @{@"allowed":@YES}; }
  if([tool isEqual:@"inspect_user_yield"]) {
    cuTestIdleSeconds=args[@"idle_seconds"];
    if([args[@"cancelled"] boolValue]) cuCancelled=1;
    return @{@"yield_ms":@(cuYieldToUser(args))};
  }
  if([tool isEqual:@"inspect_enhanced_ui_frame"]) {
    // Drives the same cuWriteWindowFrame that set_window_frame uses, against a
    // fake app and window that log every write with the enhanced-UI state.
    NSMutableDictionary *app=[@{@"writes":[NSMutableArray array]} mutableCopy];
    if(args[@"enhanced"]) app[@"AXEnhancedUserInterface"]=args[@"enhanced"];
    NSMutableDictionary *win=[@{@"app":app} mutableCopy];
    if([args[@"refuse"] boolValue]) win[@"refuse"]=@YES;
    CGRect before=CGRectMake(0,0,1100,800), after=before;
    NSString *error=nil;
    @try {
      after=cuWriteWindowFrame((__bridge AXUIElementRef)app,(__bridge AXUIElementRef)win,CGRectMake(200,120,1600,900),before,NULL,NULL);
    } @catch(NSException *e) { error=e.reason; }
    return @{@"writes":app[@"writes"],@"enhanced":app[@"AXEnhancedUserInterface"]?:NSNull.null,@"error":error?:NSNull.null,
             @"after":@{@"x":@(after.origin.x),@"y":@(after.origin.y),@"w":@(after.size.width),@"h":@(after.size.height)}};
  }
  if([tool isEqual:@"inspect_click_action"]) return @{@"action":cuClickAction((__bridge AXUIElementRef)args[@"element"],[args[@"context"] boolValue])?:NSNull.null};
  if([tool isEqual:@"inspect_hit_test_action"]) return @{@"action":cuHitTestClickAction((__bridge AXUIElementRef)args[@"element"],[args[@"context"] boolValue])?:NSNull.null};
  if([tool isEqual:@"inspect_element_identity"]) {
    cuValidateElementIdentity((__bridge AXUIElementRef)args[@"element"],args[@"target"]);
    return @{@"identity_matches":@YES};
  }
  if([tool isEqual:@"inspect_window_at_point"]) return windowAtPoint(args[@"windows"]?:@[],CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]));
  if([tool isEqual:@"inspect_window_match"]) {
    NSDictionary *b=args[@"bounds"];
    CGRect bounds=CGRectMake([b[@"x"] doubleValue],[b[@"y"] doubleValue],[b[@"w"] doubleValue],[b[@"h"] doubleValue]);
    if([args[@"minimized"] boolValue]) return cuMinimizedWindow(args[@"windows"],[args[@"pid"] intValue],@"Fixture",bounds);
    return capturableWindow(args[@"windows"],[args[@"pid"] intValue],@"Fixture",bounds,[args[@"exact_window"] unsignedIntValue]);
  }
  if([tool isEqual:@"inspect_scroll"]) { NSMutableDictionary *r=[NSMutableDictionary dictionary]; cuReportScroll(r,args[@"before"],args[@"after"],[args[@"forward"] boolValue]); return r; }
  if([tool isEqual:@"inspect_inner_label"]) return @{@"label":cuInnerLabel(args[@"element"])?:(id)NSNull.null};
  if([tool isEqual:@"inspect_scroll_bar"]) {
    id bar=cuScrollBar((__bridge AXUIElementRef)args[@"element"],[args[@"horizontal"] boolValue]);
    return @{@"value":bar?attr((__bridge AXUIElementRef)bar,@"AXValue"):NSNull.null};
  }
  if([tool isEqual:@"inspect_nearest_scroll_bar"]) {
    id bar=cuNearestScrollBar(args[@"element"],NO);
    return @{@"value":bar?attr((__bridge AXUIElementRef)bar,@"AXValue"):(id)NSNull.null};
  }
  if([tool isEqual:@"inspect_same_window"])
    return @{@"same":cuSameWindow(@{@"windows":args[@"seen"],@"window_titles":args[@"titles"]?:cuWindowTitles(args[@"seen"])},args[@"live"],[args[@"index"] integerValue])?@YES:@NO};
  if([tool isEqual:@"inspect_rebuilt_identity"]) {
    pid_t me=getpid();
    NSMutableDictionary *elements=[@{@"s:1":args[@"retained"],@"#identifiers":[NSCountedSet setWithArray:args[@"identifiers"]?:@[]]} mutableCopy];
    if(args[@"rebuilt"]) elements[@"s:1#rebuilt"]=@{@"key":cuIdentifierKey(args[@"rebuilt"]),@"row":cuRowContents(args[@"observed_row"])?:@[]};
    cuElementSnapshots=[@{@"s":@{@"elements":elements,@"pid":@(me),@"started":cuProcessInstance(me),@"complete":args[@"complete"]?:@YES}} mutableCopy];
    NSString *refused=nil;
    @try { cuValidateElementIdentity((__bridge AXUIElementRef)args[@"element"],@{@"native_ref":@"s:1",@"role":@"AXButton",@"label":args[@"label"]?:(id)NSNull.null,@"test_row":args[@"row"]?:@{}}); }
    @catch(NSException *e) { refused=e.reason; }
    return @{@"refused":refused?:(id)NSNull.null};
  }
  if([tool isEqual:@"inspect_scroll_bars_in"]) {
    BOOL mayWrite=NO;
    NSArray *bars=cuScrollBarsIn(args[@"window"],args[@"hit"],CGPointMake(5,5),NO,&mayWrite);
    return @{@"values":[bars valueForKey:@"AXValue"],@"may_write":mayWrite?@YES:@NO};
  }
  if([tool isEqual:@"inspect_nonfinite"]) return @{@"rows":@[@{@"position":@{@"x":@(NAN),@"y":@(INFINITY)},@"label":@"Moving",@"value":[@"ab😀" substringToIndex:3]}]};
  if([tool isEqual:@"inspect_action"]) return @{@"action":cuActionNamed(args[@"names"],args[@"action"])?:NSNull.null};
  if([tool isEqual:@"inspect_observation"]) {
    BOOL truncated=NO;
    cuTestActionReads=0;
    cuTestTitleUIFallbacks=0;
    if([args[@"test_node_delay_us"] isKindOfClass:NSNumber.class]) {
      int delayVal = [args[@"test_node_delay_us"] intValue];
      cuTestWalkDelayUs = (useconds_t)(delayVal > 0 ? MIN(100000, delayVal) : 0);
    } else {
      cuTestWalkDelayUs = 0;
    }
    NSArray *elements = nil;
    @try {
      elements=observeElements((__bridge AXUIElementRef)args[@"app"],args[@"windows"]?:@[],args,[args[@"list_windows"] boolValue],&truncated);
    } @finally {
      cuTestWalkDelayUs = 0;
    }
    if([args[@"include_stats"] boolValue]) {
      return @{@"elements":elements,@"truncated":@(truncated),@"action_reads":@(cuTestActionReads),@"title_ui_fallbacks":@(cuTestTitleUIFallbacks),@"info_attr_names":(__bridge NSArray *)cuInfoAttrNames()};
    }
    return @{@"elements":elements,@"truncated":@(truncated)};
  }
  if([tool isEqual:@"inspect_menu_items"]) {
    if([args[@"path"] isKindOfClass:NSArray.class]) {
      NSDictionary *fakeApp=[args[@"app"] isKindOfClass:NSDictionary.class]?args[@"app"]:@{};
      NSMutableArray *presses=[NSMutableArray array];
      NSMutableDictionary *call=[args mutableCopy]; call[@"presses"]=presses;
      @try {
        NSDictionary *res=cuInvokeMenu((__bridge AXUIElementRef)fakeApp,0,call);
        return @{@"ok":@YES,@"result":res,@"presses":presses};
      } @catch(NSException *e) {
        return @{@"ok":@NO,@"name":e.name?:@"",@"reason":e.reason?:@"",@"presses":presses};
      }
    }
    NSDictionary *fakeParent=[args[@"parent"] isKindOfClass:NSDictionary.class]?args[@"parent"]:nil;
    NSString *role=[args[@"role"] isKindOfClass:NSString.class]?args[@"role"]:@"AXMenuItem";
    NSArray<NSString *> *avail=cuMenuAvailableLabels((__bridge AXUIElementRef)fakeParent,role);
    return @{@"available":avail};
  }
  if([tool isEqual:@"inspect_web_ask"]) {
    NSMutableArray *due=[NSMutableArray array];
    for(NSNumber *at in args[@"times"]) [due addObject:@(cuWebAskDue([args[@"pid"] intValue],at.doubleValue))];
    return @{@"due":due,@"entry":cuWebAsked()[@([args[@"pid"] intValue])]?:@[]};
  }
  if([tool isEqual:@"inspect_web_area"]) return @{@"found":@(cuMayHaveWebArea(args[@"windows"]))};
  if([tool isEqual:@"inspect_follows_cursor"]) return @{@"follows":@(cuImageFollowsCursor(args[@"file"]))};
  if([tool isEqual:@"inspect_minimized"]) return @{@"minimized":@(cuElementMinimized(args[@"element"]))};
  if([tool isEqual:@"inspect_no_caret"]) return @{@"none":@[@(cuNoCaret(-1)),@(cuNoCaret(NSNotFound))],@"some":@[@(cuNoCaret(0)),@(cuNoCaret(7))]};
  if([tool isEqual:@"inspect_window_point"]) {
    cuBgLease lease={0}; lease.origin=CGPointMake([args[@"origin"][@"x"] doubleValue],[args[@"origin"][@"y"] doubleValue]);
    CGPoint at=cuWindowPoint(&lease,CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]));
    return @{@"x":@(at.x),@"y":@(at.y)};
  }
  if([tool isEqual:@"inspect_ordered_windows"]) {
    NSArray *wins=args[@"windows"]?:@[];
    pid_t pid=[args[@"pid"] intValue];
    NSArray *ordered=cuOrderedAXWindows(wins,pid);
    NSMutableArray *titles=[NSMutableArray array];
    for(id w in ordered) [titles addObject:attr((__bridge AXUIElementRef)w,@"AXTitle")?:@""];
    return @{@"titles":titles};
  }
  if([tool isEqual:@"inspect_demo_plan"]) {
    uint64_t seed = args[@"seed"] ? [args[@"seed"] unsignedLongLongValue] : 0x123456789ABCDEFULL;
    NSString *kind = args[@"kind"] ?: @"move";
    if([kind isEqualToString:@"move"]) {
      CGPoint start = CGPointMake([args[@"from"][@"x"] doubleValue], [args[@"from"][@"y"] doubleValue]);
      CGPoint dest = CGPointMake([args[@"to"][@"x"] doubleValue], [args[@"to"][@"y"] doubleValue]);
      NSArray *pts = cuDemoPlanMove(start, dest, [args[@"dragged"] boolValue], &seed);
      return @{@"points": pts};
    }
    if([kind isEqualToString:@"scroll"]) {
      NSArray *frames = cuDemoPlanScroll([args[@"dx"] intValue], [args[@"dy"] intValue], &seed);
      return @{@"frames": frames};
    }
    if([kind isEqualToString:@"type"]) {
      NSString *text = args[@"text"] ?: @"";
      NSMutableArray *chunks = [NSMutableArray array];
      for(NSUInteger j = 0; j < text.length; ) {
        NSRange r = [text rangeOfComposedCharacterSequencesForRange:NSMakeRange(j, 1)];
        [chunks addObject:[text substringWithRange:r]];
        j = NSMaxRange(r);
      }
      NSMutableArray *timings = [NSMutableArray arrayWithCapacity:chunks.count];
      NSString *prev = nil;
      for(NSUInteger j = 0; j < chunks.count; j++) {
        double dwell = 0.0, pause = 0.0;
        cuDemoTypingDelays(chunks[j], prev, j, chunks.count, &seed, &dwell, &pause);
        [timings addObject:@{@"ch": chunks[j], @"dwell_ms": @(dwell), @"pause_ms": @(pause)}];
        prev = chunks[j];
      }
      return @{@"timings": timings};
    }
    if([kind isEqualToString:@"keep_visible"]) {
      return @{@"keep": @(cuDemoShouldKeepVisible(args[@"bundle_id"], args[@"name"]))};
    }
    return @{@"ok": @NO};
  }
  if([tool isEqual:@"inspect_primary_window"]) {
    NSArray *wins=args[@"windows"]?:@[];
    pid_t pid=[args[@"pid"] intValue];
    uint32_t prefWid=[args[@"preferred_window_id"] unsignedIntValue];
    NSInteger selIdx=NSNotFound;
    uint32_t selWid=0;
    CGRect selFrame=CGRectZero;
    id chosen=cuSelectPrimaryAXWindow((__bridge AXUIElementRef)args[@"app"],wins,pid,prefWid,&selIdx,&selWid,&selFrame);
    if(args[@"launch_windows"]) {
      NSMutableDictionary *byWid=[NSMutableDictionary dictionary];
      for(NSDictionary *window in args[@"launch_windows"]) byWid[window[@"window_id"]]=window;
      return @{@"window":cuLaunchWindow(byWid,chosen,pid,selWid,selFrame)?:NSNull.null};
    }
    NSInteger resolvedArg=args[@"window_id"]?cuResolveWindowIndex(wins,pid,args[@"window_id"]):NSNotFound;
    return @{
      @"found":chosen ? @YES : @NO,
      @"window_index":chosen?@(selIdx):NSNull.null,
      @"cg_window_id":@(selWid),
      @"frame":chosen?cuRectDict(selFrame):NSNull.null,
      @"resolved_window_index":resolvedArg!=NSNotFound?@(resolvedArg):NSNull.null,
    };
  }
  if([tool isEqual:@"inspect_recording_crop"]) {
    NSDictionary *d=args[@"display"];
    NSArray *r=args[@"region"];
    CGRect bounds=CGRectMake([d[@"x"] doubleValue],[d[@"y"] doubleValue],[d[@"w"] doubleValue],[d[@"h"] doubleValue]);
    CGRect displayRect=CGRectMake(0,0,bounds.size.width,bounds.size.height);
    CGRect requested=CGRectMake([r[0] doubleValue]-bounds.origin.x,[r[1] doubleValue]-bounds.origin.y,[r[2] doubleValue],[r[3] doubleValue]);
    CGRect crop=CGRectIntersection(displayRect,requested);
    BOOL valid=!CGRectIsNull(crop) && !CGRectIsEmpty(crop) && crop.size.width>=2 && crop.size.height>=2;
    return @{@"valid":@(valid),@"crop":valid?cuRectDict(crop):NSNull.null};
  }
  if([tool isEqual:@"test_input_lease"]) {
    cuTestLockDir=args[@"lock_dir"]; cuLockInput();
    cuTestReleaseFile=args[@"release_file"];
    if([args[@"work_ms"] intValue]>0) {
      cuPrint(@{@"action_sent":@YES,@"input_lease":@YES});
      for(int elapsed=0;elapsed<[args[@"work_ms"] intValue];elapsed+=20) { cuCheckCancelled(); usleep(20000); }
    }
    return @{@"action_sent":@YES};
  }
  if([tool isEqual:@"inspect_text_event"]) {
    cuTestInheritedTextFlags=[args[@"inherited_flags"] unsignedLongLongValue];
    CGEventRef event=textEvent(args[@"text"],YES); UniChar chars[4096]; UniCharCount length=0;
    CGEventKeyboardGetUnicodeString(event,4096,&length,chars); CGEventFlags flags=CGEventGetFlags(event); CFRelease(event);
    return @{@"text":[NSString stringWithCharacters:chars length:length],@"flags":@(flags)};
  }
  // Drives the real typing logic against a fixture focused element instead of
  // a live app: `after` is the value the element reports once the text lands,
  // which a fixture omits to model an app that swallows the events.
  if([tool isEqual:@"inspect_type"]) {
    id fixture=args[@"focused"];
    return cuType(args, nil, [fixture isKindOfClass:NSDictionary.class]?[fixture mutableCopy]:nil, YES);
  }
  if([tool isEqual:@"inspect_image_ops"]) {
    size_t w=(size_t)MAX(1,MIN(4096,[args[@"w"] integerValue] ?: 400));
    size_t h=(size_t)MAX(1,MIN(4096,[args[@"h"] integerValue] ?: 300));
    uint32_t wid=[args[@"wid"] unsignedIntValue] ?: 77;
    size_t maxDim=(size_t)MAX(0,MIN(8192,[args[@"max_dimension"] integerValue]));
    BOOL fillAlpha=[args[@"blank"] boolValue] ? NO : YES;
    uint8_t rVal=(uint8_t)([args[@"r"] intValue] & 0xFF);
    uint8_t gVal=(uint8_t)([args[@"g"] intValue] & 0xFF);
    uint8_t bVal=(uint8_t)([args[@"b"] intValue] & 0xFF);
    CGColorSpaceRef rgb=CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx=CGBitmapContextCreate(NULL,w,h,8,0,rgb,(CGBitmapInfo)(kCGBitmapByteOrder32Little|kCGImageAlphaPremultipliedFirst));
    CGColorSpaceRelease(rgb);
    if(!ctx) @throw [NSException exceptionWithName:@"image" reason:@"bitmap context failed" userInfo:nil];
    if(fillAlpha) {
      CGContextSetRGBFillColor(ctx,rVal/255.0,gVal/255.0,bVal/255.0,1.0);
      CGContextFillRect(ctx,CGRectMake(0,0,(CGFloat)w,(CGFloat)h));
    }
    CGImageRef img=CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    BOOL blank=YES;
    uint64_t hash=0;
    cuInspectImage(img,wid,maxDim,&blank,&hash);
    NSString *frameHash=[NSString stringWithFormat:@"h%u-%zux%zu-%016llx",wid,w,h,(unsigned long long)hash];
    size_t outW=w, outH=h;
    if(maxDim>=256) {
      CGImageRef scaled=cuCreateScaledImage(img,maxDim);
      if(scaled) {
        outW=CGImageGetWidth(scaled);
        outH=CGImageGetHeight(scaled);
        CGImageRelease(scaled);
      }
    }
    CGImageRelease(img);
    return @{@"blank":@(blank),@"frame_hash":frameHash,@"scaled":@{@"w":@(outW),@"h":@(outH)}};
  }
  if([tool isEqual:@"inspect_mirrored_guard"]) {
    BOOL isMirrored=[args[@"mirrored"] boolValue];
    NSString *allowEnv=[args[@"allow_env"] isKindOfClass:NSString.class]?args[@"allow_env"]:nil;
    BOOL blocked=cuVirtualDisplayBlockedByMirror(isMirrored, allowEnv);
    return @{@"blocked":@(blocked),@"reason":blocked?@"mirrored_display_active":NSNull.null};
  }
#endif
  if([tool isEqual:@"permissions"]) return @{@"trusted":AXIsProcessTrusted()?@YES:@NO,@"screen_recording":CGPreflightScreenCaptureAccess()?@YES:@NO};
  if([tool isEqual:@"request_permissions"]) {
    BOOL trusted = [args[@"accessibility"] boolValue]
      ? AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{(__bridge id)kAXTrustedCheckOptionPrompt:@YES})
      : AXIsProcessTrusted();
    BOOL screen = [args[@"screen_recording"] boolValue]
      ? CGRequestScreenCaptureAccess()
      : CGPreflightScreenCaptureAccess();
    return @{@"trusted":trusted?@YES:@NO,@"screen_recording":screen?@YES:@NO};
  }
  if([tool isEqual:@"list_apps"]) {
    NSMutableArray *apps=[NSMutableArray array];
    for(NSRunningApplication *a in NSWorkspace.sharedWorkspace.runningApplications) {
      if(cuIsOwnHelper(a)) continue;
      NSInteger policy = a.activationPolicy;
      NSString *policyName = (policy >= 0 && policy <= 2) ? @[@"regular",@"accessory",@"prohibited"][policy] : @"unknown";
      [apps addObject:@{@"name":a.localizedName?:@"",@"pid":@(a.processIdentifier),@"bundle_id":a.bundleIdentifier?:@"",@"frontmost":@(a.active),@"hidden":@(a.hidden),@"activation_policy":policyName}];
    }
    return @{@"apps":apps};
  }
  if([tool isEqual:@"displays"]) {
    uint32_t n=0; CGGetActiveDisplayList(0,NULL,&n); CGDirectDisplayID ids[n > 0 ? n : 1]; if(n > 0) CGGetActiveDisplayList(n,ids,&n);
    NSMutableArray *out=[NSMutableArray array];
    for(uint32_t i=0;i<n;i++){
      if(cuIsRetiredContainerDisplayID(ids[i])) continue;
      BOOL isContainer=cuIsContainerDisplayID(ids[i]);
      CGDisplayModeRef mode=CGDisplayCopyDisplayMode(ids[i]);
      if(!mode) continue;
      CGRect b=CGDisplayBounds(ids[i]);
      size_t w=CGDisplayModeGetPixelWidth(mode),h=CGDisplayModeGetPixelHeight(mode); CGDisplayModeRelease(mode);
      if(b.size.width < 1 || b.size.height < 1) continue;
      [out addObject:@{@"index":@(out.count+1),@"id":@(ids[i]),@"main":@(ids[i]==CGMainDisplayID()),@"virtual":@(isContainer),@"container":@(isContainer),@"points":@{@"x":@(b.origin.x),@"y":@(b.origin.y),@"w":@(b.size.width),@"h":@(b.size.height)},@"pixels":@{@"w":@(w),@"h":@(h)},@"scale":@(w/b.size.width)}]; }
    return out;
  }
  if([tool isEqual:@"preview_notify"]) {
    [[NSDistributedNotificationCenter defaultCenter] postNotificationName:@"net.codewhale.computer-use.preview" object:nil userInfo:args deliverImmediately:YES];
    return @{@"updated":@YES};
  }
  if([tool isEqual:@"crop_image"]) {
    NSString *src = args[@"source"], *dest = args[@"path"];
    NSArray *reg = [args[@"region"] isKindOfClass:NSArray.class] ? args[@"region"] : nil;
    if(![src isKindOfClass:NSString.class] || !src.length || ![dest isKindOfClass:NSString.class] || !dest.length || reg.count != 4)
      @throw [NSException exceptionWithName:@"bad_args" reason:@"crop_image needs source, path, and region [x, y, w, h]" userInfo:nil];
    for(id item in reg) {
      if(![item isKindOfClass:NSNumber.class])
        @throw [NSException exceptionWithName:@"bad_args" reason:@"crop_image region elements must be numbers" userInfo:nil];
    }
    double rx = [reg[0] doubleValue], ry = [reg[1] doubleValue], rw = [reg[2] doubleValue], rh = [reg[3] doubleValue];
    CFURLRef srcUrl = (__bridge CFURLRef)[NSURL fileURLWithPath:src];
    CGImageSourceRef imgSrc = CGImageSourceCreateWithURL(srcUrl, NULL);
    if(!imgSrc) @throw [NSException exceptionWithName:@"crop" reason:@"could not read source image" userInfo:nil];
    CGImageRef img = CGImageSourceCreateImageAtIndex(imgSrc, 0, NULL);
    CFRelease(imgSrc);
    if(!img) @throw [NSException exceptionWithName:@"crop" reason:@"could not decode source image" userInfo:nil];
    size_t iw = CGImageGetWidth(img), ih = CGImageGetHeight(img);
    if(!isfinite(rx) || !isfinite(ry) || !isfinite(rw) || !isfinite(rh) || rx < 0 || ry < 0 || rw < 1 || rh < 1 || rx + rw > (double)iw || ry + rh > (double)ih) {
      CGImageRelease(img);
      @throw [NSException exceptionWithName:@"bad_args" reason:@"crop region exceeds source image pixels" userInfo:nil];
    }
    CGImageRef cropped = CGImageCreateWithImageInRect(img, CGRectMake(floor(rx), floor(ry), floor(rw), floor(rh)));
    CGImageRelease(img);
    if(!cropped) @throw [NSException exceptionWithName:@"crop" reason:@"could not crop source image" userInfo:nil];
    size_t cw = CGImageGetWidth(cropped), ch = CGImageGetHeight(cropped);
    BOOL ok = cuWriteImage(cropped, dest, YES);
    CGImageRelease(cropped);
    if(!ok) @throw [NSException exceptionWithName:@"crop" reason:@"could not write cropped PNG" userInfo:nil];
    return @{ @"ok": @YES, @"pixels": @{ @"w": @(cw), @"h": @(ch) } };
  }
  if([tool isEqual:@"window_info"]) {
    NSRunningApplication *a=resolve(args[@"app_ref"]?:args[@"input_app_ref"]);
    if(!a) @throw [NSException exceptionWithName:@"app" reason:@"application not found" userInfo:nil];
    AXUIElementRef ax=AXUIElementCreateApplication(a.processIdentifier);
    axPrepare(ax);
    NSArray *axWindows=cuOrderedAXWindows(attr(ax,@"AXWindows")?:@[],a.processIdentifier);
    NSInteger index=NSNotFound;
    CGRect preferred=CGRectZero;
    uint32_t exactWindow=0;
    BOOL valid=NO;
    uint32_t preferredWid=[args[@"preferred_window_id"] isKindOfClass:NSNumber.class]?[args[@"preferred_window_id"] unsignedIntValue]:0;
    if(args[@"window_id"]!=nil) {
      index=cuResolveWindowIndex(axWindows,a.processIdentifier,args[@"window_id"]);
      if(index!=NSNotFound && index>=0 && (NSUInteger)index<axWindows.count) {
        valid=cuFrame((__bridge AXUIElementRef)axWindows[index],&preferred);
        exactWindow=cuWindowIdForAX(axWindows[index],a.processIdentifier);
      }
    } else {
      id primary=cuSelectPrimaryAXWindow(ax,axWindows,a.processIdentifier,preferredWid,&index,&exactWindow,&preferred);
      valid=primary!=nil;
    }
    BOOL isStdSelected = (index!=NSNotFound && index>=0 && (NSUInteger)index<axWindows.count)
      && [attr((__bridge AXUIElementRef)axWindows[index],@"AXSubrole") isEqual:@"AXStandardWindow"];
    NSInteger largestStdIdx = NSNotFound;
    double largestStdArea = -1;
    for(NSUInteger i=0; i<axWindows.count; i++) {
      AXUIElementRef wr = (__bridge AXUIElementRef)axWindows[i];
      id mv = attr(wr,@"AXMinimized");
      if([mv isKindOfClass:NSNumber.class] && [mv boolValue]) continue;
      if(![attr(wr,@"AXSubrole") isEqual:@"AXStandardWindow"]) continue;
      CGRect wf = CGRectZero;
      if(!cuFrame(wr,&wf) || wf.size.width<40 || wf.size.height<40) continue;
      double area = (double)wf.size.width * (double)wf.size.height;
      if(area > largestStdArea) { largestStdArea = area; largestStdIdx = (NSInteger)i; }
    }
    if([args[@"settle"] boolValue] && exactWindow && valid) {
      CGRect last=CGRectNull, now=CGRectNull;
      NSUInteger still=0, needed=a.launchDate && -a.launchDate.timeIntervalSinceNow<5?5:1;
      for(int i=0; i<30 && still<needed && cuWindowInfoForNumber(exactWindow,&now,NULL); i++) {
        if(CGRectEqualToRect(now,last)) still++;
        else { if(i>0) needed=5; still=0; }
        last=now;
        if(still<needed) usleep(20000);
      }
      if(index!=NSNotFound && index>=0 && (NSUInteger)index<axWindows.count) valid=cuFrame((__bridge AXUIElementRef)axWindows[index],&preferred);
    }
    CFRelease(ax);
    NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionAll,kCGNullWindowID));
    NSMutableDictionary<NSNumber *, NSValue *> *minimized=[NSMutableDictionary dictionary];
    if([args[@"allow_off_space"] boolValue]) for(NSUInteger i=0;i<axWindows.count;i++) {
      id mv=attr((__bridge AXUIElementRef)axWindows[i],@"AXMinimized"); CGRect wf=CGRectZero;
      if([mv isKindOfClass:NSNumber.class] && [mv boolValue] && cuFrame((__bridge AXUIElementRef)axWindows[i],&wf)) minimized[@(i)]=[NSValue valueWithRect:NSRectFromCGRect(wf)];
    }
    NSDictionary *(^captureMinimized)(NSNumber *)=^NSDictionary *(NSNumber *i) {
      NSMutableDictionary *found=[cuMinimizedWindow(windows,a.processIdentifier,a.localizedName,NSRectToCGRect(minimized[i].rectValue)) mutableCopy];
      [found addEntriesFromDictionary:@{@"pid":@(a.processIdentifier),@"window_index":i,@"window_count":@(axWindows.count),@"minimized":@YES}];
      return found;
    };
    if(index!=NSNotFound && minimized[@(index)]) return captureMinimized(@(index));
    if(!valid && [args[@"allow_off_space"] boolValue] && (!args[@"window_id"] || [args[@"window_id"] integerValue]==0 || ([args[@"window_id"] isKindOfClass:NSNumber.class] && [args[@"window_id"] doubleValue]>=(double)axWindows.count))) {
      uint32_t wantOffWid=preferredWid;
      if(!wantOffWid && [args[@"window_id"] isKindOfClass:NSNumber.class] && [args[@"window_id"] doubleValue]>=(double)axWindows.count) wantOffWid=[args[@"window_id"] unsignedIntValue];
      NSDictionary *bestOff=nil;
      CGRect bestOffBounds=CGRectZero;
      double bestOffArea=-1;
      for(NSDictionary *w in windows) {
        if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue]!=a.processIdentifier || [w[(__bridge NSString *)kCGWindowLayer] intValue]!=0) continue;
        if(cuIsSharingIndicatorWindow(w)) continue;
        CGRect b; if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds],&b) || b.size.width<40 || b.size.height<40) continue;
        uint32_t wid=[w[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
        BOOL isMinimized=NO;
        if(!wantOffWid || wid!=wantOffWid) for(NSValue *value in minimized.allValues) { CGRect m=NSRectToCGRect(value.rectValue); if(CGRectContainsRect(CGRectInset(m,-2,-2),b) && CGRectContainsRect(CGRectInset(b,-2,-2),m)) isMinimized=YES; }
        if(isMinimized) continue;
        if(![cuWindowOnCurrentSpace(wid) isEqual:@NO]) continue;
        if(wantOffWid && wid==wantOffWid) { bestOff=w; bestOffBounds=b; break; }
        double area=(double)b.size.width*(double)b.size.height;
        if(!wantOffWid && area>bestOffArea) { bestOff=w; bestOffBounds=b; bestOffArea=area; }
      }
      if(bestOff) {
        uint32_t wid=[bestOff[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
        return @{@"window_id":@(wid),@"name":a.localizedName?:@"App",@"pid":@(a.processIdentifier),@"off_space":@YES,
                 @"title":bestOff[(__bridge NSString *)kCGWindowName]?:@"",@"points":@{@"x":@(bestOffBounds.origin.x),@"y":@(bestOffBounds.origin.y),@"w":@(bestOffBounds.size.width),@"h":@(bestOffBounds.size.height)}};
      }
    }
    if(!valid && !args[@"window_id"] && minimized.count) return captureMinimized([minimized.allKeys sortedArrayUsingSelector:@selector(compare:)].firstObject);
    if(!valid) @throw [NSException exceptionWithName:@"window" reason:@"the selected app window has no accessibility geometry; call list_windows for a valid window index" userInfo:nil];
    if(index>=0 && (NSUInteger)index<axWindows.count && cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)axWindows[index],preferred,0))
      @throw [NSException exceptionWithName:@"window" reason:@"the selected app window is not capturable; observe the app windows again" userInfo:nil];
    NSMutableDictionary *result = [capturableWindow(windows,a.processIdentifier,a.localizedName,preferred,exactWindow) mutableCopy];
    result[@"pid"] = @(a.processIdentifier);
    result[@"window_index"] = @(index);
    result[@"window_count"] = @(axWindows.count);
    result[@"is_standard_window"] = @(isStdSelected);
    if(largestStdIdx != NSNotFound) result[@"largest_standard_window_index"] = @(largestStdIdx);
    return result;
  }
  // Which application owns the point a pointer event would land on. A global
  // pointer event goes to whatever is on top, so this is what stops a click
  // meant for the agent's app from landing in the user's window.
  if([tool isEqual:@"inspect_pointer_covered"]) return @{@"covered":@(cuPointCovered(args[@"windows"],CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]),[args[@"target_pid"] intValue],args[@"own_pids"]?:@[]))};
  if([tool isEqual:@"window_at_point"]) {
    CGPoint p=CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]);
    NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
    return windowAtPoint(windows,p);
  }
  if([tool isEqual:@"app_info"]) {
    NSRunningApplication *a=resolve(args[@"app_ref"]);
    if(!a) @throw [NSException exceptionWithName:@"app" reason:@"application not found" userInfo:nil];
    if([a.bundleIdentifier isEqual:@"net.codewhale.computer-use"] && [args[@"activate"] boolValue]) @throw [NSException exceptionWithName:@"protected" reason:@"Computer Use safety controls belong to the user." userInfo:nil];
    double yieldMs=0;
    if([args[@"activate"] boolValue]) {
      cuLockInput();
      // Activation takes the person's foreground — wait for a hardware-
      // input gap first so a mid-type activation cannot swallow their
      // next keystrokes.
      yieldMs=cuYieldToUser(args);
    }
    cuCheckCancelled();
    if([args[@"activate"] boolValue] && !axActivate(a.processIdentifier)) [a activateWithOptions:0];
    if([args[@"activate"] boolValue]) for(int i=0;i<120;i++) {
      cuCheckCancelled();
      if(cuFrontmostIsPid(a.processIdentifier)) break;
      usleep(25000);
    }
    NSInteger hiddenApps = 0;
    if([args[@"activate"] boolValue] && [args[@"demo_clean_stage"] boolValue]) {
      hiddenApps = cuDemoHideOtherApps(a.processIdentifier);
    }
    BOOL isFront = cuFrontmostIsPid(a.processIdentifier);
    NSMutableDictionary *info=[@{@"found":@YES,@"name":a.localizedName?:@"",@"pid":@(a.processIdentifier),@"bundle_id":a.bundleIdentifier?:@"",@"frontmost":@(isFront)} mutableCopy];
    if(hiddenApps > 0) info[@"hidden_apps"] = @(hiddenApps);
    if(yieldMs>0) info[@"yield_ms"]=@(round(yieldMs));
    return info;
  }
  if([tool isEqual:@"kill_app"]) {
    NSString *bundle=args[@"bundle_id"], *name=args[@"name"]; NSNumber *pidNum=args[@"pid"];
    if(!bundle && !name && !pidNum) @throw [NSException exceptionWithName:@"args" reason:@"kill_app needs name, bundle_id or pid" userInfo:nil];
    if(pidNum && (![pidNum isKindOfClass:NSNumber.class] || [pidNum doubleValue]<=0 || [pidNum doubleValue]>INT_MAX || [pidNum doubleValue]!=[pidNum intValue])) @throw [NSException exceptionWithName:@"args" reason:@"kill_app pid must be a positive integer" userInfo:nil];
    // A name that matches two running apps must not guess which one to end.
    NSMutableArray *hits=[NSMutableArray array];
    for(NSRunningApplication *a in NSWorkspace.sharedWorkspace.runningApplications) {
      if(cuHasExited(a,a.processIdentifier)) continue;
      if(pidNum && a.processIdentifier!=[pidNum intValue]) continue;
      if(bundle && !matchesName(a.bundleIdentifier?:@"",bundle)) continue;
      if(name && !matchesName(a.localizedName?:@"",name)) continue;
      [hits addObject:a];
    }
    if(!hits.count) @throw [NSException exceptionWithName:@"app" reason:@"application not found" userInfo:nil];
    if(hits.count>1) {
      NSMutableArray *desc=[NSMutableArray array];
      for(NSRunningApplication *a in hits) [desc addObject:[NSString stringWithFormat:@"%@ (pid %d)",a.localizedName?:@"?",a.processIdentifier]];
      @throw [NSException exceptionWithName:@"app" reason:[NSString stringWithFormat:@"several running applications match (%@); pass pid to choose one",[desc componentsJoinedByString:@", "]] userInfo:nil];
    }
    NSRunningApplication *target=hits[0];
    pid_t tp=target.processIdentifier;
    // The helper, its host (the daemon or MCP server), and the app bundle that
    // owns this process must never be terminable through the agent surface.
    if([(target.bundleIdentifier?:@"") isEqual:@"net.codewhale.computer-use"] || tp==getpid() || tp==getppid())
      @throw [NSException exceptionWithName:@"protected" reason:@"the Computer Use helper and its host cannot be terminated by this plugin" userInfo:nil];
    [target terminate];
    for(int i=0;i<60 && !cuHasExited(target,tp);i++) { cuCheckCancelled(); usleep(50000); }
    BOOL forced=NO;
    if(!cuHasExited(target,tp) && [args[@"force"] boolValue]) {
      [target forceTerminate]; forced=YES;
      for(int i=0;i<40 && !cuHasExited(target,tp);i++) { cuCheckCancelled(); usleep(50000); }
    }
    return @{@"killed":@(cuHasExited(target,tp)),@"pid":@(tp),@"name":target.localizedName?:@"",@"force_used":@(forced)};
  }
  if([tool isEqual:@"installed_apps"]) {
    // Installed catalog: the apps a person could open, running or not. Root +
    // one level of subdirectories (e.g. /Applications/Utilities); bundle
    // identity comes from the bundle itself, never from the directory name.
    NSMutableDictionary *running=@{}.mutableCopy;
    for(NSRunningApplication *a in NSWorkspace.sharedWorkspace.runningApplications) {
      if(a.bundleIdentifier) running[a.bundleIdentifier]=@(a.processIdentifier);
    }
    NSMutableDictionary *byId=@{}.mutableCopy;
    NSFileManager *fm=NSFileManager.defaultManager;
    NSArray *roots=@[@"/Applications", @"/System/Applications", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]];
    for(NSString *root in roots) {
      cuCheckCancelled();
      NSString *top=[root stringByResolvingSymlinksInPath];
      NSMutableArray *dirs=[NSMutableArray array]; [dirs addObject:top];
      for(NSString *sub in ([fm contentsOfDirectoryAtPath:top error:nil]?:@[])) {
        if([sub hasPrefix:@"."]||[sub hasSuffix:@".app"]) continue;
        NSString *p=[top stringByAppendingPathComponent:sub];
        BOOL isDir=NO;
        if([fm fileExistsAtPath:p isDirectory:&isDir] && isDir) [dirs addObject:p];
      }
      for(NSString *dir in dirs) {
        for(NSString *item in ([fm contentsOfDirectoryAtPath:dir error:nil]?:@[])) {
          if(![item hasSuffix:@".app"]) continue;
          NSString *p=[dir stringByAppendingPathComponent:item];
          NSBundle *b=[NSBundle bundleWithPath:p];
          NSString *bid=b.bundleIdentifier;
          if(!bid || byId[bid]) continue;
          NSString *name=[b objectForInfoDictionaryKey:@"CFBundleDisplayName"];
          if(!name.length) name=[b objectForInfoDictionaryKey:@"CFBundleName"];
          if(!name.length) name=[item stringByDeletingPathExtension];
          byId[bid]=@{@"name":name,@"bundle_id":bid,@"path":p}; 
        }
      }
    }
    NSMutableArray *out=[NSMutableArray array];
    for(NSString *bid in byId) {
      NSMutableDictionary *e=[byId[bid] mutableCopy];
      NSNumber *pid=running[bid];
      e[@"running"]=(pid!=nil)?@YES:@NO;
      if(pid) e[@"pid"]=pid;
      [out addObject:e];
    }
    [out sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b){ return [a[@"name"] localizedCaseInsensitiveCompare:b[@"name"]]; }];
    return @{@"apps":out,@"count":@(out.count)};
  }
  if([tool isEqual:@"set_window_frame"]) {
    NSRunningApplication *a=resolve(args[@"app_ref"]);
    if(!a) @throw [NSException exceptionWithName:@"app" reason:@"application not found" userInfo:nil];
    NSDictionary *frame=args[@"frame"];
    double fx=NAN,fy=NAN,fw=NAN,fh=NAN;
    if([frame isKindOfClass:NSDictionary.class]) {
      fx=[frame[@"x"] doubleValue]; fy=[frame[@"y"] doubleValue];
      fw=[frame[@"w"] doubleValue]; fh=[frame[@"h"] doubleValue];
    }
    if(!isfinite(fx)||!isfinite(fy)||!isfinite(fw)||!isfinite(fh)||fw<=0||fh<=0)
      @throw [NSException exceptionWithName:@"args" reason:@"set_window_frame needs frame {x,y,w,h} with positive w/h" userInfo:nil];
    NSNumber *idxNum=args[@"window_id"];
    if(![idxNum isKindOfClass:NSNumber.class] || !isfinite([idxNum doubleValue]) || [idxNum doubleValue]!=floor([idxNum doubleValue]) || [idxNum doubleValue]<0)
      @throw [NSException exceptionWithName:@"args" reason:@"set_window_frame needs window_id (a non-negative window index from list_windows)" userInfo:nil];
    AXUIElementRef app=AXUIElementCreateApplication(a.processIdentifier);
    axPrepare(app);
    NSArray *windows=cuOrderedAXWindows(attr(app,@"AXWindows")?:@[],a.processIdentifier);
    NSInteger idx=cuResolveWindowIndex(windows,a.processIdentifier,idxNum);
    if(idx==NSNotFound || idx<0 || idx>=(NSInteger)windows.count) { CFRelease(app); @throw [NSException exceptionWithName:@"window" reason:@"window_id is out of range; call list_windows for valid indices" userInfo:nil]; }
    AXUIElementRef win=(__bridge AXUIElementRef)windows[idx];
    uint32_t cgWid=cuWindowIdForAX(windows[idx],a.processIdentifier);
    double effX=fx, effY=fy, effW=fw, effH=fh;
    BOOL parkedClamped=NO;
    if(cgWid>0) {
      cuContainerInit();
      @synchronized(cuContainerLock) {
        if(cuParkedWindows[@(cgWid)] && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID)) {
          CGRect vb=CGDisplayBounds(cuContainerDisplayID);
          if(vb.size.width>0 && vb.size.height>0) {
            effW=MIN(fw,vb.size.width);
            effH=MIN(fh,vb.size.height);
            BOOL insideVirtual=fx>=vb.origin.x && fx<vb.origin.x+vb.size.width && fy>=vb.origin.y && fy<vb.origin.y+vb.size.height;
            double rawX=insideVirtual ? fx : vb.origin.x+MAX(0.0,fx);
            double rawY=insideVirtual ? fy : vb.origin.y+MAX(0.0,fy);
            effX=MIN(MAX(rawX,vb.origin.x),vb.origin.x+vb.size.width-effW);
            effY=MIN(MAX(rawY,vb.origin.y),vb.origin.y+vb.size.height-effH);
            parkedClamped=fabs(effX-fx)>=0.5 || fabs(effY-fy)>=0.5 || fabs(effW-fw)>=0.5 || fabs(effH-fh)>=0.5;
          }
        }
      }
    }
    CGRect before=CGRectNull; cuFrame(win,&before);
    cuCheckCancelled();
    AXError pe=kAXErrorFailure, se=kAXErrorFailure;
    CGRect after=before;
    @try { after=cuWriteWindowFrame(app,win,CGRectMake(effX,effY,effW,effH),before,&pe,&se); }
    @finally { CFRelease(app); }
    if(cgWid>0) {
      cuContainerInit();
      @synchronized(cuContainerLock) {
        NSMutableDictionary *entry=cuParkedWindows[@(cgWid)];
        if(entry && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID)) {
          CGRect vb=CGDisplayBounds(cuContainerDisplayID);
          if(cuWindowFrameIsParkedInBounds(after,vb,cuContainerDisplayID)) entry[@"parked"]=cuRectDict(after);
        }
      }
    }
    BOOL verified = fabs(after.origin.x-effX)<1 && fabs(after.origin.y-effY)<1 && fabs(after.size.width-effW)<1 && fabs(after.size.height-effH)<1;
    NSMutableDictionary *done=[@{@"action_sent":@YES,@"window_id":@(idx),
             @"before":@{@"x":@(before.origin.x),@"y":@(before.origin.y),@"w":@(before.size.width),@"h":@(before.size.height)},
             @"after":@{@"x":@(after.origin.x),@"y":@(after.origin.y),@"w":@(after.size.width),@"h":@(after.size.height)},
             @"verified":@(verified)} mutableCopy];
    if(cgWid>0) done[@"cg_window_id"]=@(cgWid);
    if(parkedClamped) done[@"parked_clamped"]=@YES;
    if(pe!=kAXErrorSuccess || se!=kAXErrorSuccess) {
      done[@"ax_errors"]=@{@"position":@(pe),@"size":@(se)};
      done[@"note"]=@"the app constrained or refused part of the frame (minimum sizes and fixed-size windows are common); the after readback is what actually happened";
    }
    return done;
  }
  if([tool isEqual:@"input_owner"]) {
    if([args[@"kind"] isEqual:@"pointer"] && [args[@"point"] isKindOfClass:NSDictionary.class]) {
      NSArray *onScreen=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
      NSDictionary *hit=windowAtPoint(onScreen,CGPointMake([args[@"point"][@"x"] doubleValue],[args[@"point"][@"y"] doubleValue]));
      if(![hit[@"found"] boolValue]) return NSNull.null;
      pid_t pid=[hit[@"owner_pid"] intValue];
      NSRunningApplication *owner=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      return @{@"pid":@(pid),@"window_id":hit[@"window_id"]?:@0,@"name":owner.localizedName?:(hit[@"owner_name"]?:@""),@"bundle_id":owner.bundleIdentifier?:@""};
    }
    NSRunningApplication *front=cuFrontmostApplication();
    if(!front) return NSNull.null;
    return @{@"pid":@(front.processIdentifier),@"name":front.localizedName?:@"",@"bundle_id":front.bundleIdentifier?:@""};
  }
  NSRunningApplication *inputApp=nil;
  if([@[@"type",@"key_event",@"bg_key",@"mouse_event",@"scroll",@"hit_test",@"bg_pointer",@"hid_pointer",@"pointer_context",@"focused_control"] containsObject:tool]) {
    if([args[@"input_app_ref"] isKindOfClass:NSDictionary.class]) {
      inputApp=resolve(args[@"input_app_ref"]);
      if(!inputApp || inputApp.terminated) @throw [NSException exceptionWithName:@"focus" reason:@"input application is no longer running; open_application again" userInfo:nil];
    } else if([tool isEqual:@"hid_pointer"]) {
      inputApp=nil;
    } else if([args[@"allow_frontmost"] boolValue] && [@[@"type",@"key_event",@"bg_key",@"scroll",@"focused_control"] containsObject:tool]) {
      inputApp=cuFrontmostApplication();
      if(!inputApp || inputApp.terminated) @throw [NSException exceptionWithName:@"focus" reason:@"no frontmost application available" userInfo:nil];
    } else {
      @throw [NSException exceptionWithName:@"focus" reason:@"open_application first to bind the input destination" userInfo:nil];
    }
    if(inputApp && [inputApp.bundleIdentifier isEqual:@"net.codewhale.computer-use"]) @throw [NSException exceptionWithName:@"protected" reason:@"Computer Use safety controls belong to the user." userInfo:nil];
  }
  if((mutates || [@[@"get_app_state",@"window_info",@"list_windows",@"pointer_context"] containsObject:tool]) && cuScreenLocked())
    @throw [NSException exceptionWithName:@"screen_locked" reason:@"screen_locked: the Mac is locked; apps cannot be read or controlled until the person unlocks it. No input was sent." userInfo:nil];
  if([@[@"bg_pointer",@"hid_pointer",@"type",@"key_event",@"bg_key"] containsObject:tool]
     || ([tool isEqual:@"app_info"] && [args[@"activate"] boolValue]))
    cuFrontLeaseRestoreIfHeld();
  // The agent's pointer is drawn by the app (launcher.c), never the user's
  // cursor: glide it to the action's point, then act once it has arrived.
  NSDictionary *agentPointer=args[@"agent_pointer"];
  if([agentPointer isKindOfClass:NSDictionary.class]) {
    cuEmitAgentPointer(agentPointer, inputApp, args);
  }
  if(mutates) { cuCheckCancelled(); cuLockInput(); }
  if(!AXIsProcessTrusted()) @throw [NSException exceptionWithName:@"permission" reason:@"Accessibility permission is missing for Codewhale Computer Use (or the direct host)." userInfo:nil];
  if([tool isEqual:@"focused_control"]) {
    AXUIElementRef appEl=AXUIElementCreateApplication(inputApp.processIdentifier);
    AXUIElementSetMessagingTimeout(appEl,2.0);
    axPrepare(appEl);
    CFTypeRef value=NULL;
    AXError err=AXUIElementCopyAttributeValue(appEl,kAXFocusedUIElementAttribute,&value);
    CFRelease(appEl);
    if(err==kAXErrorNoValue || err==kAXErrorAttributeUnsupported || err==kAXErrorNotImplemented || (err==kAXErrorSuccess && !value)) return @{@"control":NSNull.null};
    if(err!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"focused_control" reason:[NSString stringWithFormat:@"focused_control_unknown: the focused control could not be read (%d)",err] userInfo:nil];
    id focused=CFBridgingRelease(value);
    AXUIElementRef el=(__bridge AXUIElementRef)focused;
    id role=attr(el,@"AXRole"), title=attr(el,@"AXTitle"), desc=attr(el,@"AXDescription");
    BOOL hasTitle=[title isKindOfClass:NSString.class] && [title length];
    BOOL hasDesc=[desc isKindOfClass:NSString.class] && [desc length];
    return @{@"control":@{@"role":[role isKindOfClass:NSString.class]?role:NSNull.null,
                          @"label":hasTitle?title:(hasDesc?desc:(cuInnerLabel(focused)?:(id)NSNull.null)),
                          @"description":hasDesc?desc:NSNull.null},
             @"app":@{@"pid":@(inputApp.processIdentifier),@"name":inputApp.localizedName?:@"",@"bundle_id":inputApp.bundleIdentifier?:@""}};
  }
  if([tool isEqual:@"type"]) {
    id focused = cuFocusedElement(inputApp.processIdentifier);
    NSDictionary *tt = args[@"target"];
    // An explicit element target overrides app-level focus for delivery
    // routing — a hosted panel's field is never the app's AXFocusedUIElement.
    if([tt isKindOfClass:NSDictionary.class]) {
      id el = cuResolvePathTarget(inputApp.processIdentifier, tt);
      if(!el) @throw [NSException exceptionWithName:@"stale" reason:@"element is no longer available; observe again" userInfo:nil];
      cuValidateElementIdentity((__bridge AXUIElementRef)el,tt);
      focused = el;
    }
    return cuType(args, inputApp, focused, NO);
  }
  if([tool isEqual:@"key_event"]) {
    double yieldMs=0;
    if([args[@"foreground_input"] boolValue] && [args[@"down"] boolValue]) {
      yieldMs=cuYieldToUser(args);
      if([args[@"activate_if_needed"] boolValue]) cuActivateForForeground(inputApp);
      cuRequireForeground(inputApp);
    }
    cuCheckCancelled();
    id result=cuPostKey(args,inputApp.processIdentifier);
    if(yieldMs>0) { NSMutableDictionary *r=[result mutableCopy]; r[@"yield_ms"]=@(round(yieldMs)); result=r; }
    if([args[@"input_lease"] boolValue] && [args[@"down"] boolValue]) { cuLeaseKey=args; cuLeasePid=inputApp.processIdentifier; cuLeaseApp=inputApp; }
    return result;
  }
  // A key chord with modifier flags through the window-record channel: menu
  // key equivalents (cmd+a, cmd+shift+g) only validate against a key window,
  // which the lease provides. Used by background select-all/replace flows.
  if([tool isEqual:@"bg_key"]) {
    if(!cuResolveBgPointer())
      @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:@"window-routed background keys are unavailable; no input was sent" userInfo:nil];
    // The window to post into: an explicit element target's window when the
    // caller names one (a panel's field, say), otherwise the focused
    // element's. An app-level AXFocusedUIElement always reports the app's own
    // window focus, which misses hosted panels entirely.
    id anchor = nil;
    NSDictionary *t = args[@"target"];
    if([t isKindOfClass:NSDictionary.class]) {
      anchor = cuResolvePathTarget(inputApp.processIdentifier, t);
      if(!anchor) @throw [NSException exceptionWithName:@"stale" reason:@"element is no longer available; observe again" userInfo:nil];
      cuValidateElementIdentity((__bridge AXUIElementRef)anchor,t);
    } else anchor = cuFocusedElement(inputApp.processIdentifier);
    NSString *kind=cuEditorKind(inputApp.bundleIdentifier,anchor);
    if(!kind && [inputApp.bundleIdentifier isEqual:@"com.microsoft.Excel"] && cuExcelGridElement(anchor) &&
       cuLiveEditor(inputApp,anchor,@"excel-cell",nil)) kind=@"excel-cell";
    NSString *role=anchor?attr((__bridge AXUIElementRef)anchor,@"AXRole"):nil;
    if(args[@"expected_editor"] && !kind) cuRefuseEditor();
    uint32_t keyWin = 0;
    CGRect keyFrame = CGRectZero;
    pid_t keyOwner = 0;
    NSString *winRole = nil;
    if(!kind && anchor) {
      if(!(cuElementWindow(anchor, inputApp.processIdentifier, &keyWin, &keyOwner, &winRole)
           && cuWindowInfoForNumber(keyWin, &keyFrame, nil))) {
        keyWin = 0;
      }
    }
    if(!kind && !keyWin && ![t isKindOfClass:NSDictionary.class]) {
      cuFallbackInputWindowForPid(inputApp.processIdentifier, &keyWin, &keyFrame, &winRole);
    }
    if(!kind && !keyWin) @throw [NSException exceptionWithName:@"focus" reason:@"no focused window for a window-routed key; focus a control first" userInfo:nil];
    cuBgLease lease={0};
    NSDictionary *editor=nil;
    NSString *why = nil;
    if(kind) editor=cuEditorLease(inputApp,anchor,kind,args,&lease);
    else if(!cuBgLeaseBegin(inputApp, keyWin, YES, args, &lease, &why))
      @throw [NSException exceptionWithName:@"bg_dispatch_unavailable" reason:why userInfo:nil];
    @try {
      if(!kind && cuTextRole(role) && ![role isEqual:@"AXWebArea"]) {
        if(!cuFocusTextTarget(anchor,args)) @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: key target could not be focused; no key was sent" userInfo:nil];
      }
      if(t) cuValidateElementIdentity((__bridge AXUIElementRef)anchor,t);
      cuWindowChord(&lease,[args[@"code"] unsignedShortValue],[args[@"flags"] unsignedLongLongValue]);
    } @finally {}
    NSMutableDictionary *receipt = [@{@"action_sent":@YES, @"code":@([args[@"code"] unsignedShortValue]), @"strategy":@"pid-routed", @"keyboard_delivery":@"process", @"front_lease":@NO,@"window":@{@"id":@(lease.postWin)}} mutableCopy];
    if(winRole) receipt[@"window_role"] = winRole;
    if(editor && [args[@"code"] unsignedShortValue]==36 && ![args[@"flags"] unsignedLongLongValue]) {
      BOOL closed=cuEditorClosed(inputApp,editor);
      receipt[@"verified"]=@(closed);
      receipt[@"editor_closed"]=@(closed);
      receipt[@"verification_scope"]=@"editor-closed";
      receipt[@"editor"]=editor;
      if(!closed) receipt[@"verification_required"]=@"observation";
    } else if(!editor && [inputApp.bundleIdentifier isEqual:@"com.apple.finder"] &&
              [args[@"code"] unsignedShortValue]==36 && ![args[@"flags"] unsignedLongLongValue] && anchor &&
              [@[@"AXOutline",@"AXList",@"AXBrowser"] containsObject:role?:@""]) {
      NSDictionary *opened=cuOpenedRenameEditor(inputApp,keyWin);
      receipt[@"verified"]=opened?@YES:@NO;
      receipt[@"verification_scope"]=@"editor-opened";
      if(opened) receipt[@"editor"]=opened;
      else receipt[@"verification_required"]=@"observation";
    }
    if(lease.postPid != lease.targetPid) receipt[@"window_owner_pid"] = @(lease.postPid);
    return receipt;
  }
  if([tool isEqual:@"mouse_event"]) {
    CGPoint p=CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]);
    CGEventRef event=CGEventCreateMouseEvent(NULL,[args[@"type"] unsignedIntValue],p,[args[@"button"] unsignedIntValue]);
    CGEventSetIntegerValueField(event,kCGMouseEventClickState,[args[@"clickState"] longLongValue]);
    // Address the window as well as the process using public event fields.
    // Dispatch is not delivery: a toolkit may still discard these events.
    // This primitive needs effect readback before a caller can rely on it.
    if([args[@"windowNumber"] longLongValue]>0) {
      CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointer,[args[@"windowNumber"] longLongValue]);
      CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,[args[@"windowNumber"] longLongValue]);
    }
    cuCheckCancelled();
    CGEventPostToPid(inputApp.processIdentifier,event); CFRelease(event); return @{@"action_sent":@YES};
  }
  // Accessibility-first coordinate action: resolve the point against the bound
  // application's AX tree and press the element it names. Callers fall back to
  // raw CGEvents when this reports found=NO, so it must fail closed rather than
  // guess: a point owned by another process, or a point that only lands on a
  // container, is not a press.
  if([tool isEqual:@"hit_test"]) {
    BOOL followsCursor=[args[@"perform"] boolValue] && [cuPointerToolkit(inputApp)[@"follows_cursor"] boolValue];
    CGPoint p=CGPointMake([args[@"x"] doubleValue],[args[@"y"] doubleValue]);
    AXUIElementRef appEl=AXUIElementCreateApplication(inputApp.processIdentifier);
    AXUIElementSetMessagingTimeout(appEl,2.0);
    axPrepare(appEl);
    uint32_t observedNumber = 0;
    CGRect observedFrame = CGRectZero;
    BOOL pinned = args[@"observed_window"] != nil;
    if(pinned) cuObservedWindow(args[@"observed_window"],inputApp.processIdentifier,p,&observedNumber,&observedFrame);
    AXUIElementRef raw=NULL;
    AXError err=pinned ? kAXErrorNoValue : AXUIElementCopyElementAtPosition(appEl,(float)p.x,(float)p.y,&raw);
    id hit=nil;
    if(err==kAXErrorSuccess && raw) {
      pid_t owner=0;
      if(AXUIElementGetPid(raw,&owner)==kAXErrorSuccess && owner==inputApp.processIdentifier) hit=CFBridgingRelease(raw);
      else CFRelease(raw); // Another app may cover a background window. Search only our own tree below.
    }
    if(hit) {
      id cur=hit;
      for(int depth=0; cur && depth<64; depth++) {
        AXUIElementRef el=(__bridge AXUIElementRef)cur;
        id role=attr(el,@"AXRole");
        if([role isEqual:@"AXWindow"]) {
          CGRect wf=CGRectZero;
          uint32_t ew=cuWindowIdForAX(cur,inputApp.processIdentifier);
          if(cuFrame(el,&wf) && cuIsAXWindowSharingIndicator(el,wf,ew)) hit=nil;
          break;
        }
        if([role isEqual:@"AXApplication"]) break;
        cur=attr(el,@"AXParent");
      }
    }

    id chosen=nil;
    BOOL insideSheet=NO;
    NSString *operation=args[@"operation"]?:@"click";
    BOOL scrolling=[operation hasPrefix:@"scroll"];
    // 1. The element under the point, or the nearest ancestor that can be
    //    pressed — a label inside a button is the common case.
    for(id cur=hit; cur && !chosen;) {
      AXUIElementRef el=(__bridge AXUIElementRef)cur;
      id role=attr(el,@"AXRole");
      if([role isEqual:@"AXSheet"]) insideSheet=YES;
      if([role isEqual:@"AXWindow"] || [role isEqual:@"AXApplication"]) break;
      if(scrolling?cuScrollBar(el,[operation isEqual:@"scroll-horizontal"])!=nil:cuHitTestClickAction(el,[operation isEqual:@"context"])!=nil) { chosen=cur; break; }
      if(scrolling && cuIsOverlay(role)) break;
      cur=attr(el,@"AXParent");
    }
    // 2. Otherwise search downward for the smallest control covering the point.
    if(!chosen) {
      int budget=1500; double area=0; id best=nil;
      if(hit) cuSearch((__bridge AXUIElementRef)hit,p,0,&budget,&best,&area,operation);
      else {
        NSArray *axWins=attr(appEl,@"AXWindows")?:@[];
        if(pinned) {
          for(id w in axWins) {
            id minVal=attr((__bridge AXUIElementRef)w,@"AXMinimized");
            if([minVal isKindOfClass:NSNumber.class] && [minVal boolValue]) continue;
            NSString *subrole=attr((__bridge AXUIElementRef)w,@"AXSubrole");
            if([subrole isEqual:@"AXStandardWindow"]) continue;
            CGRect frame=CGRectZero;
            if(!cuFrame((__bridge AXUIElementRef)w,&frame) || frame.size.width<2 || frame.size.height<2 || !CGRectContainsPoint(frame,p)) continue;
            uint32_t ew=cuWindowIdForAX(w,inputApp.processIdentifier);
            if(cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,frame,ew)) continue;
            if(ew==observedNumber || (!ew && cuRectsMatchTolerance(frame,observedFrame,2.0))) continue;
            cuSearch((__bridge AXUIElementRef)w,p,0,&budget,&best,&area,operation);
            if(best) break;
          }
          if(!best) {
            id targetWin=nil;
            for(id w in axWins) {
              CGRect frame=CGRectZero;
              if(!cuFrame((__bridge AXUIElementRef)w,&frame) || !CGRectContainsPoint(frame,p)) continue;
              uint32_t ew=cuWindowIdForAX(w,inputApp.processIdentifier);
              if(cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,frame,ew)) continue;
              if(ew==observedNumber) { targetWin=w; break; }
            }
            if(!targetWin) {
              for(id w in axWins) {
                CGRect frame=CGRectZero;
                if(!cuFrame((__bridge AXUIElementRef)w,&frame) || !CGRectContainsPoint(frame,p)) continue;
                uint32_t ew=cuWindowIdForAX(w,inputApp.processIdentifier);
                if(cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,frame,ew)) continue;
                if(cuRectsMatchTolerance(frame,observedFrame,2.0) && (!ew || ew==observedNumber)) { targetWin=w; break; }
              }
            }
            if(targetWin) {
              NSArray *sheets=attr((__bridge AXUIElementRef)targetWin,@"AXSheets");
              if(sheets.count) {
                for(id sheet in sheets) cuSearch((__bridge AXUIElementRef)sheet,p,0,&budget,&best,&area,operation);
                insideSheet=YES;
              } else cuSearch((__bridge AXUIElementRef)targetWin,p,0,&budget,&best,&area,operation);
            }
          }
        } else {
          for(id w in axWins) {
            CGRect frame=CGRectZero;
            if(!cuFrame((__bridge AXUIElementRef)w,&frame) || !CGRectContainsPoint(frame,p)) continue;
            uint32_t ew=cuWindowIdForAX(w,inputApp.processIdentifier);
            if(cuIsAXWindowSharingIndicator((__bridge AXUIElementRef)w,frame,ew)) continue;
            // A sheet owns the window's interaction, even when the sheet does not cover p.
            NSArray *sheets=attr((__bridge AXUIElementRef)w,@"AXSheets");
            if(sheets.count) {
              for(id sheet in sheets) cuSearch((__bridge AXUIElementRef)sheet,p,0,&budget,&best,&area,operation);
              insideSheet=YES;
            } else cuSearch((__bridge AXUIElementRef)w,p,0,&budget,&best,&area,operation);
            break; // Never click through another window of the same app.
          }
        }
      }
      chosen=best;
    }
    CFRelease(appEl);
    if(!chosen) {
      // A web popup button reports unpressable on purpose (its menu only opens
      // from a real mouse event); name it so the caller can poll for the menu
      // through Chromium's post-activation AX rebuild.
      if(hit) {
        for(id cur=hit; cur;) {
          AXUIElementRef el=(__bridge AXUIElementRef)cur;
          id role=attr(el,@"AXRole");
          if([role isEqual:@"AXWindow"] || [role isEqual:@"AXApplication"]) break;
          if([@[@"AXMenuButton",@"AXPopUpButton"] containsObject:role] && axHasWebAncestor(el))
            return @{@"found":@NO,@"reason":@"web_popup_requires_real_click"};
          cur=attr(el,@"AXParent");
        }
      }
      return @{@"found":@NO,@"reason":hit?@"no_pressable_element_at_point":@"no_element_at_point"};
    }

    // A press invokes the control's action directly, which would sail straight
    // past a window-modal sheet that a real click cannot cross. Refuse instead:
    // the caller must deal with the sheet.
    if(!insideSheet) {
      id owner=chosen;
      for(int up=0; up<12 && owner; up++) {
        AXUIElementRef el=(__bridge AXUIElementRef)owner;
        id role=attr(el,@"AXRole");
        if([role isEqual:@"AXSheet"]) { insideSheet=YES; break; }
        if([role isEqual:@"AXWindow"]) {
          for(id kid in attr(el,@"AXChildren")) {
            if([attr((__bridge AXUIElementRef)kid,@"AXRole") isEqual:@"AXSheet"])
              return @{@"found":@NO,@"reason":@"window_blocked_by_modal_sheet"};
          }
          break;
        }
        owner=attr(el,@"AXParent");
      }
    }

    NSDictionary *element=info((__bridge AXUIElementRef)chosen,0,0,@[]);
    if(![args[@"perform"] boolValue]) return @{@"found":@YES,@"element":element,@"action_sent":@NO};
    CGRect chosenFrame=CGRectZero;
    if(followsCursor && (!cuFrame((__bridge AXUIElementRef)chosen,&chosenFrame) || !CGRectContainsPoint(chosenFrame,p))) cuRefusePointerToolkit();
    cuCheckCancelled();
    NSMutableDictionary *receipt=[(scrolling?cuScroll((__bridge AXUIElementRef)chosen,args):cuClick((__bridge AXUIElementRef)chosen,[operation isEqual:@"context"],args)) mutableCopy];
    receipt[@"found"]=@YES; receipt[@"element"]=element; return receipt;
  }
  if([tool isEqual:@"pointer_context"]) return cuPointerContext(inputApp,args,nil);
  if([tool isEqual:@"bg_pointer"]) return cuBgPointer(inputApp, args);
  if([tool isEqual:@"hid_pointer"]) return cuHidPointer(inputApp, args);
  if([tool isEqual:@"scroll"]) {
    cuCheckCancelled();
    CGEventRef event=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitLine,2,[args[@"dy"] intValue],[args[@"dx"] intValue]); CGEventPostToPid(inputApp.processIdentifier,event); CFRelease(event); return @{@"action_sent":@YES};
  }
  if([tool isEqual:@"cursor_position"]) {
    CGEventRef event=CGEventCreate(NULL); CGPoint p=CGEventGetLocation(event); CFRelease(event); return @{@"x":@(p.x),@"y":@(p.y)};
  }
  NSDictionary *targetDict=[args[@"target"] isKindOfClass:NSDictionary.class]?args[@"target"]:nil;
  NSRunningApplication *a=resolve(args[@"app_ref"]?:targetDict[@"app_ref"]?:args[@"input_app_ref"]);
  if(!a) @throw [NSException exceptionWithName:@"app" reason:@"application not found" userInfo:nil];
  if(mutates && [a.bundleIdentifier isEqual:@"net.codewhale.computer-use"]) @throw [NSException exceptionWithName:@"protected" reason:@"Computer Use safety controls belong to the user." userInfo:nil];
  AXUIElementRef app=AXUIElementCreateApplication(a.processIdentifier);
  AXUIElementSetMessagingTimeout(app,2.0);
  axPrepare(app);
  @try {
    if([tool isEqual:@"invoke_menu"]) return cuInvokeMenu(app,a.processIdentifier,args);
    NSArray *ws=cuOrderedAXWindows(attr(app,@"AXWindows")?:@[],a.processIdentifier);
    NSDictionary *identity=@{@"found":@YES,@"name":a.localizedName?:@"",@"pid":@(a.processIdentifier),@"bundle_id":a.bundleIdentifier?:@"",@"frontmost":@(a.active)};
    if([tool isEqual:@"get_app_state"] || [tool isEqual:@"list_windows"]) {
      BOOL truncated=NO;
      BOOL list=[tool isEqual:@"list_windows"];
      double webLimit=[args[@"timeout_ms"] isKindOfClass:NSNumber.class]?MAX(0,[args[@"timeout_ms"] doubleValue])/1000.0:cuWebAskInterval;
      BOOL webContent=list || cuAwaitWebContent(app,a,&ws,webLimit);
      double observing=cuNow();
      cuObservationDeadline=observing+6.0;
      NSArray *out=observeElements(app,ws,args,list,&truncated);
      // A window that vends no descendants at all is not a page — it is an app
      // whose content tree is mid-rebuild (Chromium tears down and rebuilds
      // its accessibility tree across activation transitions, which takes
      // seconds). Poll briefly rather than returning an empty UI. A filtered
      // observe (query/role) legitimately matches nothing, so only unfiltered
      // observes earn the wait.
      // While a menu lease is held for this app, the thing being waited on is
      // the open menu's items: they reappear only when Chromium's rebuilt
      // tree re-vends them, so poll until an in-window AXMenuItem exists.
      BOOL leaseHeld = cuFrontLeaseHeldForPid(a.processIdentifier);
      int maxAttempts = leaseHeld ? 20 : 8;
      for(int attempt=0; !list && attempt<maxAttempts; attempt++) {
        BOOL empty = hasOrphanWebArea(out);
        if(!ws.count) {
          NSArray *visible=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID));
          for(NSDictionary *w in visible) if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue]==a.processIdentifier && [w[(__bridge NSString *)kCGWindowLayer] intValue]==0) { empty=YES; break; }
        }
        if(!empty && !args[@"query"] && !args[@"role"]) {
          if(leaseHeld) {
            empty = YES;
            for(NSDictionary *d in out) {
              if([d[@"role"] isEqual:@"AXMenuItem"] && [d[@"windowIndex"] integerValue] >= 0) { empty = NO; break; }
            }
          } else if(ws.count) {
            BOOL anyContent = NO;
            for(NSDictionary *d in out) {
              if([d[@"windowIndex"] integerValue] >= 0 && [d[@"path"] count] > 0) { anyContent = YES; break; }
            }
            empty = !anyContent;
          }
        }
        if(!empty || cuNow()-observing>=9.0) break;
        usleep(300000);
        cuCheckCancelled();
        ws=cuOrderedAXWindows(attr(app,@"AXWindows")?:ws,a.processIdentifier);
        truncated=NO;
        out=observeElements(app,ws,args,list,&truncated);
      }
      NSMutableDictionary *d=[identity mutableCopy]; d[list?@"windows":@"elements"]=out; d[@"truncated"]=@(truncated);
      for(NSDictionary *element in out) if([element[@"role"] isEqual:@"AXWebArea"]) { webContent=YES; break; }
      if(!webContent) d[@"web_content"]=@"unavailable";
      return d;
    }
    if([tool isEqual:@"resolve_element"]) {
      NSInteger wi=[args[@"windowIndex"] integerValue];
      id el=wi==-1?attr(app,@"AXMenuBar"):wi==-2?(__bridge id)app:(wi>=0 && wi<ws.count?ws[wi]:nil);
      if(!el) return @{@"found":@NO,@"element":[NSNull null],@"reason":@"window_not_found"};
      for(NSNumber *i in args[@"path"]?:@[]) { el=cuChildAt(el,i.unsignedIntegerValue); if(!el) return @{@"found":@NO,@"element":[NSNull null],@"reason":@"path_not_found"}; }
      if(args[@"native_ref"]) cuValidateElementIdentity((__bridge AXUIElementRef)el,args);
      return @{@"found":@YES,@"element":info((__bridge AXUIElementRef)el,0,wi,args[@"path"]?:@[]),@"reason":[NSNull null]};
    }
    NSDictionary *t=args[@"target"]; NSInteger wi=[t[@"windowIndex"] integerValue];
    id el=wi==-1?attr(app,@"AXMenuBar"):wi==-2?(__bridge id)app:(wi>=0 && wi<ws.count?ws[wi]:nil);
    if(!el) @throw [NSException exceptionWithName:@"stale" reason:@"window is no longer available; observe again" userInfo:nil];
    for(NSNumber *i in t[@"path"]) { el=cuChildAt(el,i.unsignedIntegerValue); if(!el) @throw [NSException exceptionWithName:@"stale" reason:@"element is no longer available; observe again" userInfo:nil]; }
    if(wi>=0) {
      NSArray *sheets=attr((__bridge AXUIElementRef)ws[wi],@"AXSheets");
      if(sheets.count) {
        BOOL inside=NO; id ancestor=el;
        for(int depth=0;ancestor && depth<64;depth++) {
          for(id sheet in sheets) if(CFEqual((__bridge CFTypeRef)ancestor,(__bridge CFTypeRef)sheet)) inside=YES;
          if(inside) break;
          ancestor=attr((__bridge AXUIElementRef)ancestor,@"AXParent");
        }
        if(!inside) @throw [NSException exceptionWithName:@"modal" reason:@"window blocked by modal sheet; observe and handle the dialog first" userInfo:nil];
      }
    }
    cuCheckCancelled();
    if([t[@"type"] isEqual:@"element"]) cuValidateElementIdentity((__bridge AXUIElementRef)el,t);
    if([tool isEqual:@"click_element"]) return cuClick((__bridge AXUIElementRef)el,[args[@"context"] boolValue],args);
    if([tool isEqual:@"scroll_element"]) return cuScroll((__bridge AXUIElementRef)el,args);
    AXError e=kAXErrorFailure;
    if([tool isEqual:@"get_value"]) {
      id v=attr((__bridge AXUIElementRef)el,@"AXValue");
      return @{@"ok":@YES,@"strategy":@"a11y",@"value":v?:[NSNull null],@"role":attr((__bridge AXUIElementRef)el,@"AXRole")?:[NSNull null]};
    }
    if([tool isEqual:@"set_value"]) {
      NSString *role=attr((__bridge AXUIElementRef)el,@"AXRole");
      if(axHasWebAncestor((__bridge AXUIElementRef)el)) return cuReplaceWebText(args,a,el);
      BOOL numeric=[@[@"AXIncrementor",@"AXSlider",@"AXStepper",@"AXValueIndicator",@"AXProgressIndicator"] containsObject:role];
      id value=args[@"value"];
      if(numeric) {
        // These controls type AXValue as a number. Writing a string is the
        // classic "clears the field instead of setting it" bug — a web
        // incrementor may coerce "" over "150" and report success.
        if(![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()) {
          NSString *s=[value isKindOfClass:NSString.class]?value:[value description];
          static NSNumberFormatter *fmt=nil;
          if(!fmt) { fmt=[NSNumberFormatter new]; fmt.locale=[NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"]; fmt.numberStyle=NSNumberFormatterDecimalStyle; }
          NSNumber *n=[fmt numberFromString:s];
          if(!n) @throw [NSException exceptionWithName:@"value" reason:[NSString stringWithFormat:@"%@ takes a numeric AXValue; %@ does not parse — focus the control and type instead",role?:@"this control",s] userInfo:nil];
          value=n;
        }
      }
      if([role isEqual:@"AXTextArea"] && [value isKindOfClass:NSString.class] && cuSettable((__bridge AXUIElementRef)el,@"AXSelectedText") && cuSettable((__bridge AXUIElementRef)el,@"AXSelectedTextRange")) {
        e=cuReplaceTextArea(el,args,a.processIdentifier);
      } else e=AXUIElementSetAttributeValue((__bridge AXUIElementRef)el,kAXValueAttribute,(__bridge CFTypeRef)value);
      if(e==kAXErrorSuccess) {
        usleep(60000);
        id after=attr((__bridge AXUIElementRef)el,@"AXValue");
        BOOL verified=NO;
        if(numeric) verified=[after isKindOfClass:NSNumber.class] && fabs([after doubleValue]-[value doubleValue])<1e-6;
        else verified=[after isKindOfClass:NSString.class] && [after isEqual:value];
        NSMutableDictionary *done=[@{@"action_sent":@YES,@"strategy":@"a11y",@"role":role?:[NSNull null],@"after":after?:[NSNull null],@"verified":@(verified),@"verification_scope":@"control-value"} mutableCopy];
        if(!verified) done[@"note"]=@"AXValue write did not verify: the control kept its own value (Electron/web text elements and numeric steppers commonly ignore background AXValue writes). Focus the element and use type instead, then verify with get_value.";
        return done;
      }
    }
    else if([tool isEqual:@"focus_element"]) {
      NSString *role=attr((__bridge AXUIElementRef)el,@"AXRole");
      if(cuTextRole(role) && ![role isEqual:@"AXWebArea"]) {
        if(!cuFocusTextTarget(el,args)) @throw [NSException exceptionWithName:@"focus" reason:@"text_focus_unconfirmed: the control did not acquire text focus; observe its editable child or use keyboard navigation" userInfo:nil];
        e=kAXErrorSuccess;
      } else e=AXUIElementSetAttributeValue((__bridge AXUIElementRef)el,kAXFocusedAttribute,kCFBooleanTrue);
    }
    else if([tool isEqual:@"select_text"]) return cuSelectText(el,args,a.processIdentifier);
    else if([tool isEqual:@"perform_action"]){ CFArrayRef actions=NULL; AXUIElementCopyActionNames((__bridge AXUIElementRef)el,&actions); NSArray *names=CFBridgingRelease(actions); NSString *action=cuActionNamed(names,args[@"action"]); if(!action) @throw [NSException exceptionWithName:@"action" reason:@"action is not advertised by this element" userInfo:nil]; cuCheckCancelled(); e=AXUIElementPerformAction((__bridge AXUIElementRef)el,(__bridge CFStringRef)action); }
    if(e!=kAXErrorSuccess) @throw [NSException exceptionWithName:@"action" reason:[NSString stringWithFormat:@"accessibility action failed: %d",e] userInfo:nil];
    NSMutableDictionary *done=[@{@"action_sent":@YES,@"strategy":@"a11y"} mutableCopy];
    if([tool isEqual:@"focus_element"]) done[@"focused"]=@YES;
    return done;
  } @finally { CFRelease(app); }
}
typedef OSStatus (*cuKeyFocusFn)(ProcessSerialNumber *, uint32_t *);
typedef OSStatus (*cuPsnPidFn)(const ProcessSerialNumber *, pid_t *);
typedef CGError (*cuStealFocusFn)(uint32_t, uint32_t, int32_t *);
typedef CGError (*cuReleaseFocusFn)(int32_t);
typedef uint32_t (*cuMainConnFn)(void);
typedef int (*cuPMCreateFn)(CFStringRef, uint32_t, CFStringRef, uint32_t *);
typedef int (*cuPMReleaseFn)(uint32_t);
static cuKeyFocusFn cuKeyFocus;
static cuPsnPidFn cuPsnPid;
static cuStealFocusFn cuStealFocus;
static cuReleaseFocusFn cuReleaseFocus;
static cuMainConnFn cuMainConn;
static cuPMCreateFn cuPMCreate;
static cuPMReleaseFn cuPMRelease;
static NSObject *cuAgentLock;
static dispatch_queue_t cuAgentQ, cuAgentWriteQ;
static NSMutableDictionary<NSNumber *, NSMutableDictionary *> *cuGuards;
static NSMutableDictionary<NSString *, NSMutableDictionary *> *cuAgentActions;
static NSMutableDictionary<NSNumber *, NSValue *> *cuTargetTaps;
static NSMutableDictionary<NSNumber *, NSMutableDictionary *> *cuWatches;
static CFMachPortRef cuFrontTap;
static pid_t cuFrontTapPid;
static double cuLookupUntil;
static uint64_t cuEpoch, cuTailGen, cuTapTeardownGen, cuAwakeGen;
static uint64_t cuReleased, cuMissed, cuReverted, cuRestored;
static NSDictionary *cuLate;
static uint32_t cuAwakeId;
static double cuAwakeUntil;
static double cuNow(void) { return NSProcessInfo.processInfo.systemUptime; }
static BOOL cuAgentResolve(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    cuResolveBgPointer();
    void *sl = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY);
    void *hs = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", RTLD_LAZY);
    void *io = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_LAZY);
    if(sl) {
      cuKeyFocus = (cuKeyFocusFn)dlsym(sl, "SLPSGetKeyFocusProcess");
      cuStealFocus = (cuStealFocusFn)dlsym(sl, "SLPSStealKeyFocusReturningID");
      cuReleaseFocus = (cuReleaseFocusFn)dlsym(sl, "SLPSReleaseKeyFocusWithID");
      cuMainConn = (cuMainConnFn)dlsym(sl, "SLSMainConnectionID");
    }
    if(hs) cuPsnPid = (cuPsnPidFn)dlsym(hs, "GetProcessPID");
    if(io) { cuPMCreate = (cuPMCreateFn)dlsym(io, "IOPMAssertionCreateWithName"); cuPMRelease = (cuPMReleaseFn)dlsym(io, "IOPMAssertionRelease"); }
  });
  return cuResolveBgPointer() && cuPsnPid;
}
static BOOL cuScreenLocked(void) {
  NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  return [session[@"CGSSessionScreenIsLocked"] boolValue];
}
static pid_t cuPidOfPSN(ProcessSerialNumber *psn) {
  pid_t pid = 0;
  if(!cuPsnPid || (psn->highLongOfPSN == 0 && psn->lowLongOfPSN == 0) || cuPsnPid(psn, &pid) != 0) return 0;
  return pid;
}
static pid_t cuAgentFrontPid(void) {
  ProcessSerialNumber psn = {0, 0};
  if(!cuAgentResolve() || cuGetFront(&psn) != 0) return 0;
  return cuPidOfPSN(&psn);
}
static pid_t cuAgentKeyFocusPid(void) {
  ProcessSerialNumber psn = {0, 0};
  uint32_t second[4] = {0};
  if(!cuAgentResolve() || !cuKeyFocus || cuKeyFocus(&psn, second) != 0) return 0;
  return cuPidOfPSN(&psn);
}
static NSArray<NSDictionary *> *cuAgentWindows(void) {
  NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
  NSMutableArray *out = [NSMutableArray array];
  pid_t own = getpid();
  for(NSDictionary *w in list) {
    int layer = [w[(__bridge NSString *)kCGWindowLayer] intValue];
    pid_t pid = [w[(__bridge NSString *)kCGWindowOwnerPID] intValue];
    if(pid == own || !((layer >= 0 && layer <= 20) || layer == kCGPopUpMenuWindowLevel)) continue;
    if(cuIsSharingIndicatorWindow(w)) continue;
    CGRect b = CGRectZero;
    CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], &b);
    if(b.size.width < 2 || b.size.height < 2) continue;
    [out addObject:@{ @"window_id": w[(__bridge NSString *)kCGWindowNumber] ?: @0, @"pid": @(pid), @"layer": @(layer),
                      @"app": w[(__bridge NSString *)kCGWindowOwnerName] ?: @"", @"title": w[(__bridge NSString *)kCGWindowName] ?: @"",
                      @"bounds": @{ @"x": @(b.origin.x), @"y": @(b.origin.y), @"w": @(b.size.width), @"h": @(b.size.height) } }];
  }
  return out;
}
static uint32_t cuFrontWindowOfPid(pid_t pid, NSArray *windows) {
  for(NSDictionary *w in windows ?: cuAgentWindows()) if([w[@"pid"] intValue] == pid && [w[@"layer"] intValue] == 0) return [w[@"window_id"] unsignedIntValue];
  return 0;
}
static BOOL cuTargetAllWindowsParked(pid_t target, NSArray *windows) {
  if(target <= 0 || !cuHasParkedWindowForPid(target)) return NO;
  BOOL sawTarget = NO;
  for(NSDictionary *w in windows) {
    if([w[@"pid"] intValue] != target || [w[@"layer"] intValue] != 0) continue;
    sawTarget = YES;
    uint32_t wid = [w[@"window_id"] unsignedIntValue];
    if(wid > 0 && cuIsWindowParkedForPid(wid, target)) continue;
    NSDictionary *b = w[@"bounds"];
    CGPoint center = CGPointMake([b[@"x"] doubleValue] + [b[@"w"] doubleValue] / 2.0,
                                 [b[@"y"] doubleValue] + [b[@"h"] doubleValue] / 2.0);
    if(!cuContainerContainsPoint(center)) return NO;
  }
  return sawTarget;
}
static BOOL cuTargetAboveFront(pid_t target, pid_t front, NSArray *windows) {
  if(target <= 0 || front <= 0 || target == front) return NO;
  BOOL targetFirst = NO;
  for(NSDictionary *w in windows ?: cuAgentWindows()) {
    if([w[@"layer"] intValue] != 0) continue;
    pid_t pid = [w[@"pid"] intValue];
    if(pid == front) return targetFirst;
    if(pid == target) {
      NSDictionary *b = w[@"bounds"];
      CGPoint center = CGPointMake([b[@"x"] doubleValue] + [b[@"w"] doubleValue] / 2.0,
                                   [b[@"y"] doubleValue] + [b[@"h"] doubleValue] / 2.0);
      if(cuContainerContainsPoint(center)) continue;
      targetFirst = YES;
    }
  }
  return NO;
}
static BOOL cuUserSwitchedRecently(void) {
  CGEventType kinds[] = { kCGEventLeftMouseDown, kCGEventRightMouseDown, kCGEventOtherMouseDown };
  for(int i = 0; i < 3; i++) {
    double since = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kinds[i]);
    if(isfinite(since) && since >= 0 && since < 1.0) return YES;
  }
  return (CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState) & (kCGEventFlagMaskCommand | kCGEventFlagMaskControl)) != 0;
}
static BOOL cuRestoreFrontIfRaised(pid_t target, pid_t front, NSArray *windows) {
  if(cuAgentFrontPid() != front || !cuTargetAboveFront(target, front, windows)) return NO;
  AXUIElementRef app = AXUIElementCreateApplication(front);
  AXUIElementSetMessagingTimeout(app, 0.5);
  id window = attr(app, @"AXFocusedWindow");
  AXError e = window ? AXUIElementPerformAction((__bridge AXUIElementRef)window, kAXRaiseAction) : kAXErrorFailure;
  CFRelease(app);
  if(e != kAXErrorSuccess)
    [[NSRunningApplication runningApplicationWithProcessIdentifier:front] activateWithOptions:NSApplicationActivateAllWindows];
  @synchronized(cuAgentLock) { cuRestored++; }
  return YES;
}
static BOOL cuRevertActivation(pid_t target, pid_t front) {
  if(target <= 0) return NO;
  pid_t now = cuAgentFrontPid();
  if(!now || !front || now == front || now != target || now == getpid() || now == getppid()) return NO;
  if(cuUserSwitchedRecently()) return NO;
  BOOL restored = NO;
  uint32_t wid = cuFrontWindowOfPid(front, nil);
  ProcessSerialNumber psn;
  if(wid && cuGetPSN(front, &psn) == 0 && cuSetFront(&psn, wid, 0x200) == 0) {
    cuPostWindowRecord(&psn, wid, 0x01);
    cuPostWindowRecord(&psn, wid, 0x02);
    restored = cuAgentFrontPid() == front;
  }
  if(!restored) [[NSRunningApplication runningApplicationWithProcessIdentifier:front] activateWithOptions:0];
  @synchronized(cuAgentLock) { cuReverted++; }
  return YES;
}
static BOOL cuGuardLive(NSDictionary *g, double now) {
  return ([g[@"leases"] intValue] > 0 && now - [g[@"armed_at"] doubleValue] < 30.0) || now < [g[@"until"] doubleValue];
}
static BOOL cuIsGuarded(pid_t pid) {
  @synchronized(cuAgentLock) {
    NSMutableDictionary *g = cuGuards[@(pid)];
    if(!g || [g[@"epoch"] unsignedLongLongValue] != cuEpoch) return NO;
    return cuGuardLive(g, cuNow());
  }
}
static BOOL cuReleaseTargetTheft(void) {
  if(!cuStealFocus || !cuReleaseFocus || !cuMainConn) return NO;
  @synchronized(cuAgentLock) { cuLookupUntil = cuNow() + 0.5; }
  int32_t own = 0;
  if(cuStealFocus(cuMainConn(), 0xC80, &own) != 0 || own == 0) return NO;
  cuReleaseFocus(own);
  for(int back = 1; back <= 4; back++) {
    int32_t theft = own - back;
    if(theft != 0 && cuReleaseFocus(theft) == 0) return YES;
  }
  return NO;
}
static void cuWaitMenuWindow(pid_t pid, double budget) {
  double deadline = cuNow() + budget;
  while(cuNow() < deadline) {
    NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for(NSDictionary *w in list)
      if([w[(__bridge NSString *)kCGWindowOwnerPID] intValue] == pid && [w[(__bridge NSString *)kCGWindowLayer] intValue] >= kCGPopUpMenuWindowLevel) return;
    usleep(1000);
  }
}
static CGEventRef cuFrontTapCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) { @autoreleasepool {
  if(type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) { if(cuFrontTap) CGEventTapEnable(cuFrontTap, true); return event; }
  if(type != 21 || !event || CGEventGetIntegerValueField(event, 64) != 0x4000) return event;
  int64_t thief = CGEventGetIntegerValueField(event, 73);
  if(thief == getpid()) return NULL;
  if(thief <= 0 || thief > INT32_MAX || !cuIsGuarded((pid_t)thief) || cuAgentFrontPid() == (pid_t)thief) return event;
  pid_t target = (pid_t)thief, front = cuFrontTapPid;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
    cuWaitMenuWindow(target, 0.15);
    cuRestoreFrontIfRaised(target, front, nil);
    BOOL released = cuReleaseTargetTheft();
    @synchronized(cuAgentLock) { if(released) cuReleased++; else cuMissed++; }
  });
  return NULL;
} }
static CGEventRef cuTargetTapCallback(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) { @autoreleasepool {
  if(type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    @synchronized(cuAgentLock) { for(NSValue *v in cuTargetTaps.allValues) CGEventTapEnable((CFMachPortRef)v.pointerValue, true); }
    return event;
  }
  if(type != 21 || !event || CGEventGetIntegerValueField(event, 64) != 0x4000) return event;
  BOOL inLookup;
  @synchronized(cuAgentLock) { inLookup = cuNow() < cuLookupUntil; }
  return inLookup && CGEventGetIntegerValueField(event, 73) == getpid() ? NULL : event;
} }
static CFMachPortRef cuInstallTap(pid_t pid, CGEventTapCallBack callback) {
  CFMachPortRef port = CGEventTapCreateForPid(pid, kCGHeadInsertEventTap, kCGEventTapOptionDefault, 1ULL << 21, callback, NULL);
  if(!port) return NULL;
  CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(NULL, port, 0);
  if(!source) { CFMachPortInvalidate(port); CFRelease(port); return NULL; }
  CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
  CFRelease(source);
  CGEventTapEnable(port, true);
  return port;
}
static void cuRemoveTap(CFMachPortRef port) {
  if(!port) return;
  CGEventTapEnable(port, false);
  CFMachPortInvalidate(port);
  CFRelease(port);
}
static BOOL cuEnsureTaps(pid_t front, pid_t target) {
  CFMachPortRef existingFront = NULL;
  pid_t existingPid = 0;
  @synchronized(cuAgentLock) {
    existingFront = cuFrontTap;
    existingPid = cuFrontTapPid;
  }
  if(existingPid != front || !existingFront) {
    cuRemoveTap(existingFront);
    CFMachPortRef installed = cuInstallTap(front, cuFrontTapCallback);
    @synchronized(cuAgentLock) {
      cuFrontTap = installed;
      cuFrontTapPid = installed ? front : 0;
    }
    existingFront = installed;
  }
  if(!existingFront) return NO;
  BOOL have;
  @synchronized(cuAgentLock) { have = cuTargetTaps[@(target)] != nil; }
  if(!have) {
    CFMachPortRef port = cuInstallTap(target, cuTargetTapCallback);
    if(port) @synchronized(cuAgentLock) { cuTargetTaps[@(target)] = [NSValue valueWithPointer:port]; }
  }
  return YES;
}
static void cuScheduleTapTeardown(double delay) {
  uint64_t gen;
  @synchronized(cuAgentLock) { gen = ++cuTapTeardownGen; }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    NSMutableArray *idle = [NSMutableArray array];
    BOOL none = NO;
    CFMachPortRef frontToRemove = NULL;
    double nextDelay = 0;
    @synchronized(cuAgentLock) {
      if(cuTapTeardownGen != gen) return;
      double now = cuNow();
      for(NSNumber *pid in cuGuards.allKeys)
        if(!cuGuardLive(cuGuards[pid], now)) [cuGuards removeObjectForKey:pid];
      for(NSString *aid in cuAgentActions.allKeys)
        if(now - [cuAgentActions[aid][@"at"] doubleValue] > 60.0) [cuAgentActions removeObjectForKey:aid];
      for(NSNumber *pid in cuTargetTaps.allKeys) if(!cuGuards[pid]) { [idle addObject:cuTargetTaps[pid]]; [cuTargetTaps removeObjectForKey:pid]; }
      none = cuGuards.count == 0;
      if(none) {
        frontToRemove = cuFrontTap;
        cuFrontTap = NULL;
        cuFrontTapPid = 0;
      } else {
        double maxLeft = 0;
        for(NSDictionary *g in cuGuards.allValues) {
          double leaseLeft = [g[@"leases"] intValue] > 0 ? (30.0 - (now - [g[@"armed_at"] doubleValue])) : 0;
          double untilLeft = [g[@"until"] doubleValue] - now;
          double left = fmax(leaseLeft, untilLeft);
          if(left > maxLeft) maxLeft = left;
        }
        nextDelay = fmax(1.0, maxLeft + 0.5);
      }
    }
    for(NSValue *v in idle) cuRemoveTap((CFMachPortRef)v.pointerValue);
    if(frontToRemove) cuRemoveTap(frontToRemove);
    if(nextDelay > 0) cuScheduleTapTeardown(nextDelay);
  });
}
static void cuNoteActivity(double awake) {
  if(awake <= 0 || !cuPMCreate) return;
  uint64_t gen;
  @synchronized(cuAgentLock) {
    cuAwakeUntil = cuNow() + awake;
    gen = ++cuAwakeGen;
    if(!cuAwakeId) cuPMCreate(CFSTR("PreventUserIdleDisplaySleep"), 255, CFSTR("Codewhale Computer Use is working"), &cuAwakeId);
  }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((awake + 1) * NSEC_PER_SEC)), cuAgentQ, ^{
    @synchronized(cuAgentLock) {
      if(cuAwakeGen != gen) return;
      if(cuAwakeId && cuNow() >= cuAwakeUntil) { cuPMRelease(cuAwakeId); cuAwakeId = 0; }
    }
  });
}
static NSArray *cuNewWindows(NSSet *before, NSArray *now) {
  NSMutableArray *out = [NSMutableArray array];
  for(NSDictionary *w in now) if(![before containsObject:w[@"window_id"]]) [out addObject:w];
  return out;
}
static void cuAgentArm(NSDictionary *req, void (^reply)(NSDictionary *)) {
  dispatch_async(cuAgentQ, ^{ @autoreleasepool {
    if(!cuAgentResolve()) { reply(@{ @"ok": @NO, @"error": @"agent_unavailable" }); return; }
    pid_t target = [req[@"target_pid"] intValue];
    pid_t front = cuAgentFrontPid(), holder = cuAgentKeyFocusPid() ?: front;
    NSArray *windows = cuAgentWindows();
    NSMutableSet *ids = [NSMutableSet set];
    for(NSDictionary *w in windows) [ids addObject:w[@"window_id"]];
    NSString *aid = NSUUID.UUID.UUIDString;
    __block BOOL guarded = NO;
    uint64_t epoch;
    NSArray *earlier;
    BOOL tapsAlreadyReady = NO;
    @synchronized(cuAgentLock) {
      epoch = cuEpoch;
      earlier = cuLate && cuNow() - [cuLate[@"at"] doubleValue] < 10 ? cuLate[@"new_windows"] : @[];
      cuLate = nil;
      cuTailGen++;
      if(target > 0) {
        NSMutableDictionary *g = cuGuards[@(target)] ?: [@{ @"leases": @0 } mutableCopy];
        g[@"leases"] = @([g[@"leases"] intValue] + 1);
        g[@"until"] = @(cuNow() + 3.0);
        g[@"armed_at"] = @(cuNow());
        g[@"epoch"] = @(epoch);
        cuGuards[@(target)] = g;
      }
      tapsAlreadyReady = (cuFrontTap != NULL && cuFrontTapPid == front && cuTargetTaps[@(target)] != nil);
    }
    if(target > 0 && front > 0 && holder == front && front != target && front != getpid() && cuStealFocus && cuReleaseFocus && cuMainConn) {
      if(tapsAlreadyReady) {
        guarded = YES;
      } else {
        dispatch_sync(dispatch_get_main_queue(), ^{
          guarded = cuEnsureTaps(front, target);
        });
      }
    }
    BOOL above = cuTargetAboveFront(target, front, windows);
    @synchronized(cuAgentLock) {
      cuAgentActions[aid] = [@{ @"at": @(cuNow()), @"target": @(target), @"front": @(front), @"ids": ids, @"epoch": @(epoch), @"above": @(above), @"earlier": earlier ?: @[],
                           @"released": @(cuReleased), @"missed": @(cuMissed), @"reverted": @(cuReverted), @"restored": @(cuRestored) } mutableCopy];
    }
    cuNoteActivity([req[@"awake_s"] doubleValue]);
    cuScheduleTapTeardown(31.0);
    reply(@{ @"ok": @YES, @"action": aid, @"front_pid": @(front), @"key_focus_pid": @(holder), @"key_focus_guard": @(guarded), @"screen_locked": @(cuScreenLocked()) });
  } });
}
static void cuWatchTick(NSNumber *key, int64_t delayMs) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delayMs * NSEC_PER_MSEC), cuAgentQ, ^{ @autoreleasepool {
    NSMutableDictionary *w;
    uint64_t epoch, tailNow;
    @synchronized(cuAgentLock) { w = cuWatches[key]; epoch = cuEpoch; tailNow = cuTailGen; }
    if(!w) return;
    double now = cuNow();
    pid_t target = key.intValue, front = [w[@"front"] intValue];
    BOOL live = [w[@"epoch"] unsignedLongLongValue] == epoch;
    if(live && [w[@"reverts"] intValue] < 3 && cuRevertActivation(target, front)) w[@"reverts"] = @([w[@"reverts"] intValue] + 1);
    BOOL needOrder = live && [w[@"order"] boolValue] && [w[@"restores"] intValue] < 3 && ![w[@"all_parked"] boolValue];
    BOOL needLate = [w[@"tail"] unsignedLongLongValue] == tailNow && now < [w[@"late_until"] doubleValue];
    if((needOrder || needLate) && now - [w[@"last_win_scan"] doubleValue] >= 0.18) {
      w[@"last_win_scan"] = @(now);
      NSArray *windows = cuAgentWindows();
      BOOL allParked = cuTargetAllWindowsParked(target, windows);
      w[@"all_parked"] = @(allParked);
      if(needOrder && !allParked && cuRestoreFrontIfRaised(target, front, windows)) {
        w[@"restores"] = @([w[@"restores"] intValue] + 1);
      }
      if(needLate) {
        NSArray *fresh = cuNewWindows(w[@"ids"], windows);
        if(fresh.count > [w[@"seen"] count]) {
          w[@"seen"] = fresh;
          @synchronized(cuAgentLock) { if(cuTailGen == [w[@"tail"] unsignedLongLongValue]) cuLate = @{ @"at": @(now), @"new_windows": fresh }; }
        }
      }
    }
    BOOL more = live && now < [w[@"until"] doubleValue];
    @synchronized(cuAgentLock) { if(!more && cuWatches[key] == w) [cuWatches removeObjectForKey:key]; }
    if(more) {
      double elapsed = now - [w[@"started_at"] doubleValue];
      int64_t nextMs = elapsed < 0.3 ? 50 : (elapsed < 1.0 ? 120 : 250);
      cuWatchTick(key, nextMs);
    }
  } });
}
static void cuWatchStart(pid_t target, pid_t front, NSSet *ids, uint64_t epoch, uint64_t tail, BOOL order, NSArray *seen, BOOL allParked) {
  NSNumber *key = @(target);
  BOOL running;
  double now = cuNow();
  @synchronized(cuAgentLock) {
    NSMutableDictionary *w = cuWatches[key];
    running = w != nil && [w[@"epoch"] unsignedLongLongValue] == epoch;
    if(!running) { w = [@{ @"reverts": @0, @"restores": @0 } mutableCopy]; cuWatches[key] = w; }
    [w addEntriesFromDictionary:@{ @"front": @(front), @"ids": ids, @"epoch": @(epoch), @"tail": @(tail), @"order": @(order), @"seen": seen,
                                   @"started_at": @(now), @"last_win_scan": @(now), @"all_parked": @(allParked),
                                   @"until": @(now + 2.5), @"late_until": @(now + 1.0) }];
  }
  if(!running) cuWatchTick(key, 50);
}
static void cuAgentSettle(NSDictionary *req, void (^reply)(NSDictionary *)) {
  NSString *aid = req[@"action"];
  NSNumber *reportArg = [req[@"report_ms"] isKindOfClass:NSNumber.class] ? req[@"report_ms"] : nil;
  BOOL immediate = reportArg != nil && [reportArg doubleValue] <= 0.0;
  double report = reportArg ? fmax(0.0, [reportArg doubleValue] / 1000.0) : 0.3;
  dispatch_async(cuAgentQ, ^{ @autoreleasepool {
    NSMutableDictionary *a;
    @synchronized(cuAgentLock) { a = cuAgentActions[aid]; if(a) [cuAgentActions removeObjectForKey:aid]; }
    if(!a) { reply(@{ @"ok": @NO, @"error": @"unknown_action" }); return; }
    pid_t target = req[@"target_pid"] ? [req[@"target_pid"] intValue] : [a[@"target"] intValue], front = [a[@"front"] intValue];
    NSSet *ids = a[@"ids"];
    uint64_t epoch = [a[@"epoch"] unsignedLongLongValue];
    BOOL order = ![a[@"above"] boolValue];
    NSArray *fresh = @[];
    NSArray *lastWindows = nil;
    BOOL allParked = NO;
    pid_t nowFront = front;
    if(immediate) {
      uint64_t current;
      @synchronized(cuAgentLock) { current = cuEpoch; }
      lastWindows = cuAgentWindows();
      allParked = cuTargetAllWindowsParked(target, lastWindows);
      if(current == epoch) {
        (void)cuRevertActivation(target, front);
        if(order && !allParked) (void)cuRestoreFrontIfRaised(target, front, lastWindows);
      }
      fresh = cuNewWindows(ids, lastWindows);
      nowFront = cuAgentFrontPid();
    } else {
      double deadline = cuNow() + report;
      BOOL reverted = NO, restored = NO;
      do {
        if(report > 0) {
          double left = deadline - cuNow();
          if(left > 0) usleep((useconds_t)(fmin(0.015, left) * 1e6));
        }
        uint64_t current;
        @synchronized(cuAgentLock) { current = cuEpoch; }
        lastWindows = cuAgentWindows();
        allParked = cuTargetAllWindowsParked(target, lastWindows);
        if(current == epoch) {
          if(!reverted) reverted = cuRevertActivation(target, front);
          if(order && !restored && !allParked) restored = cuRestoreFrontIfRaised(target, front, lastWindows);
        }
        fresh = cuNewWindows(ids, lastWindows);
        nowFront = cuAgentFrontPid();
        if(fresh.count) break;
      } while(cuNow() < deadline);
    }
    pid_t keyNow = cuAgentKeyFocusPid();
    NSMutableDictionary *result;
    @synchronized(cuAgentLock) {
      pid_t leased = [a[@"target"] intValue];
      if(leased > 0) {
        NSMutableDictionary *g = cuGuards[@(leased)];
        if(g) { g[@"leases"] = @(MAX(0, [g[@"leases"] intValue] - 1)); g[@"until"] = @(cuNow() + 3.0); }
      }
      result = [@{ @"ok": @YES, @"new_windows": fresh, @"front_pid_before": @(front), @"front_pid_after": @(nowFront),
                   @"foreground_changed": @(front && nowFront && front != nowFront),
                   @"key_focus_released": @(cuReleased - [a[@"released"] unsignedLongLongValue]),
                   @"key_focus_missed": @(cuMissed - [a[@"missed"] unsignedLongLongValue]),
                   @"self_activation_reverted": @(cuReverted - [a[@"reverted"] unsignedLongLongValue]),
                   @"window_order_restored": @(cuRestored - [a[@"restored"] unsignedLongLongValue]),
                   @"key_focus_pid": @(keyNow),
                   @"earlier_new_windows": a[@"earlier"] ?: @[] } mutableCopy];
    }
    if(immediate) result[@"deferred"] = @YES;
    reply(result);
    uint64_t tail;
    @synchronized(cuAgentLock) { tail = cuTailGen; }
    cuWatchStart(target, front, ids, epoch, tail, order, fresh, allParked);
    cuScheduleTapTeardown(4.0);
  } });
}
static void cuAgentWaitWindow(NSDictionary *req, void (^reply)(NSDictionary *)) {
  pid_t pid = [req[@"pid"] intValue];
  double deadline = cuNow() + MIN(30.0, MAX(0.1, [req[@"timeout_ms"] doubleValue] / 1000.0));
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    double firstNonStdAt = 0;
    while(YES) { @autoreleasepool {
      NSMutableDictionary<NSNumber *, NSDictionary *> *byWid = [NSMutableDictionary dictionary];
      NSDictionary *largestCG = nil;
      double largestArea = -1;
      for(NSDictionary *w in cuAgentWindows()) {
        int layer = [w[@"layer"] intValue];
        if([w[@"pid"] intValue] != pid || (layer != 0 && layer != NSFloatingWindowLevel)) continue;
        NSDictionary *b = w[@"bounds"];
        double ww = [b[@"w"] doubleValue], wh = [b[@"h"] doubleValue];
        if(ww < 40 || wh < 40) continue;
        byWid[w[@"window_id"]] = w;
        if(layer == 0 && ww * wh > largestArea) { largestCG = w; largestArea = ww * wh; }
      }
      BOOL trusted = byWid.count && AXIsProcessTrusted();
      if(!trusted && largestCG) {
        reply(@{ @"ok": @YES, @"window": largestCG, @"front_pid": @(cuAgentFrontPid()) });
        return;
      }
      if(trusted) {
        AXUIElementRef appEl = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(appEl, 0.25);
        axPrepare(appEl);
        NSArray *axWins = attr(appEl, @"AXWindows") ?: @[];
        uint32_t selWid = 0;
        CGRect selFrame = CGRectZero;
        id selWin = cuSelectPrimaryAXWindow(appEl, axWins, pid, 0, NULL, &selWid, &selFrame);
        BOOL isStd = selWin && [attr((__bridge AXUIElementRef)selWin, @"AXSubrole") isEqual:@"AXStandardWindow"];
        CFRelease(appEl);
        NSDictionary *matched = cuLaunchWindow(byWid,selWin,pid,selWid,selFrame);
        if(matched) {
          if(isStd) {
            reply(@{ @"ok": @YES, @"window": matched, @"front_pid": @(cuAgentFrontPid()) });
            return;
          }
          if(firstNonStdAt == 0) firstNonStdAt = cuNow();
          if(cuNow() - firstNonStdAt >= 0.35 || cuNow() >= deadline) {
            reply(@{ @"ok": @YES, @"window": matched, @"front_pid": @(cuAgentFrontPid()) });
            return;
          }
        } else firstNonStdAt = 0;
      }
      if(cuNow() >= deadline) { reply(@{ @"ok": @YES, @"window": NSNull.null, @"front_pid": @(cuAgentFrontPid()) }); return; }
      usleep(50000);
    } }
  });
}
typedef CFArrayRef (*cuCopySpacesFn)(uint32_t, int, CFArrayRef);
typedef CFStringRef (*cuCopyDisplayForWindowFn)(uint32_t, uint32_t);
typedef uint64_t (*cuDisplaySpaceFn)(uint32_t, CFStringRef);
typedef CFArrayRef (*cuHWCaptureFn)(uint32_t, uint32_t *, int, uint32_t);
static cuCopySpacesFn cuCopySpaces;
static cuCopyDisplayForWindowFn cuCopyDisplayForWindow;
static cuDisplaySpaceFn cuDisplaySpace;
static cuHWCaptureFn cuHWCapture;
static void cuResolveCapture(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    void *sl = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY);
    if(!sl) return;
    cuCopySpaces = (cuCopySpacesFn)dlsym(sl, "SLSCopySpacesForWindows");
    cuCopyDisplayForWindow = (cuCopyDisplayForWindowFn)dlsym(sl, "SLSCopyManagedDisplayForWindow");
    cuDisplaySpace = (cuDisplaySpaceFn)dlsym(sl, "SLSManagedDisplayGetCurrentSpace");
    cuHWCapture = (cuHWCaptureFn)dlsym(sl, "SLSHWCaptureWindowList");
    if(!cuMainConn) cuMainConn = (cuMainConnFn)dlsym(sl, "SLSMainConnectionID");
  });
}
static NSNumber *cuWindowOnCurrentSpace(uint32_t wid) {
  cuResolveCapture();
  if(!cuCopySpaces || !cuCopyDisplayForWindow || !cuDisplaySpace || !cuMainConn) return nil;
  uint32_t cid = cuMainConn();
  NSArray *spaces = CFBridgingRelease(cuCopySpaces(cid, 0x7, (__bridge CFArrayRef)@[@(wid)]));
  CFStringRef display = cuCopyDisplayForWindow(cid, wid);
  if(!display) return spaces.count ? nil : @NO;
  uint64_t current = cuDisplaySpace(cid, display);
  CFRelease(display);
  if(!current || ![spaces isKindOfClass:NSArray.class]) return nil;
  return @([spaces containsObject:@(current)]);
}
static BOOL cuImageBlank(CGImageRef image) {
  if(!image || CGImageGetWidth(image) < 1 || CGImageGetHeight(image) < 1) return YES;
  enum { side = 48 };
  uint8_t px[side * side * 4];
  memset(px, 0, sizeof px);
  CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(px, side, side, 8, side * 4, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
  CGColorSpaceRelease(rgb);
  if(!ctx) return NO;
  CGContextSetInterpolationQuality(ctx, kCGInterpolationLow);
  CGContextDrawImage(ctx, CGRectMake(0, 0, side, side), image);
  CGContextRelease(ctx);
  for(size_t i = 3; i < sizeof px; i += 4) if(px[i]) return NO;
  return YES;
}
static void cuInspectImage(CGImageRef image, uint32_t wid, size_t maxDim, BOOL *outBlank, uint64_t *outHash) {
  if(!image) {
    if(outBlank) *outBlank = YES;
    if(outHash) *outHash = 0;
    return;
  }
  size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  if(w < 1 || h < 1) {
    if(outBlank) *outBlank = YES;
    if(outHash) *outHash = 0;
    return;
  }
  enum { side = 96 };
  const size_t total = side * side * 4;
  uint8_t *px = calloc(total, 1);
  if(!px) {
    if(outBlank) *outBlank = NO;
    if(outHash) *outHash = 0;
    return;
  }
  CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(px, side, side, 8, side * 4, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
  CGColorSpaceRelease(rgb);
  if(!ctx) {
    free(px);
    if(outBlank) *outBlank = NO;
    if(outHash) *outHash = 0;
    return;
  }
  CGContextSetInterpolationQuality(ctx, kCGInterpolationLow);
  CGContextDrawImage(ctx, CGRectMake(0, 0, side, side), image);
  CGContextRelease(ctx);
  BOOL blank = YES;
  uint64_t hash = 14695981039346656037ULL;
  const uint64_t prime = 1099511628211ULL;
  uint64_t meta[4] = { (uint64_t)w, (uint64_t)h, (uint64_t)wid, (uint64_t)maxDim };
  const uint8_t *mb = (const uint8_t *)meta;
  for(size_t i = 0; i < sizeof meta; i++) {
    hash ^= mb[i];
    hash *= prime;
  }
  for(size_t i = 0; i < total; i += 4) {
    if(px[i + 3]) blank = NO;
    hash ^= px[i];     hash *= prime;
    hash ^= px[i + 1]; hash *= prime;
    hash ^= px[i + 2]; hash *= prime;
    hash ^= px[i + 3]; hash *= prime;
  }
  free(px);
  if(outBlank) *outBlank = blank;
  if(outHash) *outHash = hash;
}
static CGImageRef cuCreateScaledImage(CGImageRef image, size_t maxDim) {
  if(!image || maxDim < 256) return NULL;
  size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  if(!w || !h || (w <= maxDim && h <= maxDim)) return NULL;
  double ratio = (double)maxDim / (double)(w > h ? w : h);
  size_t nw = MAX((size_t)2, (size_t)llround((double)w * ratio));
  size_t nh = MAX((size_t)2, (size_t)llround((double)h * ratio));
  CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(NULL, nw, nh, 8, 0, rgb, (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst));
  CGColorSpaceRelease(rgb);
  if(!ctx) return NULL;
  CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
  CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)nw, (CGFloat)nh), image);
  CGImageRef scaled = CGBitmapContextCreateImage(ctx);
  CGContextRelease(ctx);
  return scaled;
}
static CGImageRef cuHWCaptureWindow(uint32_t wid) {
  cuResolveCapture();
  if(!cuHWCapture || !cuMainConn) return NULL;
  uint32_t window = wid;
  CFArrayRef images = cuHWCapture(cuMainConn(), &window, 1, (1u << 11) | (1u << 8));
  if(!images) return NULL;
  CGImageRef image = NULL;
  if(CFArrayGetCount(images) > 0) {
    CFTypeRef first = CFArrayGetValueAtIndex(images, 0);
    if(first && CFGetTypeID(first) == CGImageGetTypeID()) image = (CGImageRef)CFRetain(first);
  }
  CFRelease(images);
  return image;
}
static CGImageRef cuSCKCaptureWindow(uint32_t wid, NSString **why) API_AVAILABLE(macos(14.0)) {
  __block SCShareableContent *content = nil;
  __block NSError *error = nil;
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:NO completionHandler:^(SCShareableContent *c, NSError *e) { content = c; error = e; dispatch_semaphore_signal(sem); }];
  if(dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC)) != 0) { *why = @"shareable content timed out"; return NULL; }
  if(!content) { *why = error.localizedDescription ?: @"no shareable content"; return NULL; }
  SCWindow *window = nil;
  for(SCWindow *w in content.windows) if(w.windowID == wid) { window = w; break; }
  if(!window) { *why = @"ScreenCaptureKit does not list the window"; return NULL; }
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
  SCStreamConfiguration *config = [SCStreamConfiguration new];
  CGFloat scale = filter.pointPixelScale > 0 ? filter.pointPixelScale : 2;
  CGRect rect = filter.contentRect;
  if(rect.size.width < 1 || rect.size.height < 1) rect = window.frame;
  config.width = (size_t)MAX(1, llround(rect.size.width * scale));
  config.height = (size_t)MAX(1, llround(rect.size.height * scale));
  config.showsCursor = NO;
  config.ignoreShadowsSingleWindow = YES;
  __block CGImageRef image = NULL;
  [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef img, NSError *e) {
    if(img) image = CGImageRetain(img);
    error = e;
    dispatch_semaphore_signal(sem);
  }];
  if(dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) != 0) { *why = @"capture timed out"; return NULL; }
  if(!image) *why = error.localizedDescription ?: @"no image";
  return image;
}
static BOOL cuWriteImage(CGImageRef image, NSString *file, BOOL png) {
  CFURLRef url = (__bridge CFURLRef)[NSURL fileURLWithPath:file];
  CGImageDestinationRef dest = CGImageDestinationCreateWithURL(url, png ? CFSTR("public.png") : CFSTR("public.jpeg"), 1, NULL);
  if(!dest) return NO;
  NSDictionary *props = png ? @{} : @{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.85 };
  CGImageDestinationAddImage(dest, image, (__bridge CFDictionaryRef)props);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  return ok;
}
static void cuAgentCapture(NSDictionary *req, void (^reply)(NSDictionary *)) {
  uint32_t wid = [req[@"window_id"] unsignedIntValue];
  NSString *file = req[@"file"];
  BOOL png = [req[@"format"] isEqual:@"png"];
  size_t maxDim = 0;
  if([req[@"max_dimension"] isKindOfClass:NSNumber.class]) {
    NSInteger rawMax = [req[@"max_dimension"] integerValue];
    if(rawMax >= 256 && rawMax <= 8192) maxDim = (size_t)rawMax;
  }
  if(!wid || ![file isKindOfClass:NSString.class] || !file.length) { reply(@{ @"ok": @NO, @"error": @"bad_args" }); return; }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
    NSString *revokeReason = nil;
    if(cuResidentStreamIsRevoked(&revokeReason)) {
      reply(@{ @"ok": @NO, @"error": [NSString stringWithFormat:@"sharing_stopped: %@; capture refused", revokeReason] });
      return;
    }
    if(cuScreenLocked()) { reply(@{ @"ok": @NO, @"error": @"screen_locked" }); return; }
    NSNumber *onSpace = cuWindowOnCurrentSpace(wid);
    NSMutableArray *tried = [NSMutableArray array];
    CGImageRef image = NULL;
    NSString *route = nil;
    CGImageRef streamImg = cuResidentStreamCopyFrame(wid);
    if(streamImg) {
      if(cuImageBlank(streamImg)) {
        CGImageRelease(streamImg);
        [tried addObject:@{ @"route": @"screencapturekit-stream", @"ok": @NO, @"reason": @"blank frame" }];
      } else {
        image = streamImg;
        route = @"screencapturekit-stream";
        [tried addObject:@{ @"route": @"screencapturekit-stream", @"ok": @YES, @"reason": NSNull.null }];
      }
    }
    NSArray *order = @[@"window-backing-store", @"screencapturekit"];
    for(NSString *r in order) {
      if(image) break;
      NSString *why = nil;
      CGImageRef candidate = NULL;
      if([r isEqual:@"screencapturekit"]) {
        if(@available(macOS 14.0, *)) candidate = cuSCKCaptureWindow(wid, &why);
        else why = @"needs macOS 14";
      } else {
        candidate = cuHWCaptureWindow(wid);
        if(!candidate) why = @"no backing store image";
      }
      if(candidate && cuImageBlank(candidate)) { CGImageRelease(candidate); candidate = NULL; why = @"blank frame"; }
      [tried addObject:@{ @"route": r, @"ok": @(candidate != NULL), @"reason": why ?: NSNull.null }];
      if(candidate) { image = candidate; route = r; break; }
    }
    if(!image) { reply(@{ @"ok": @NO, @"error": @"capture_failed", @"tried": tried, @"on_current_space": onSpace ?: NSNull.null }); return; }
    if(maxDim >= 256) {
      CGImageRef scaled = cuCreateScaledImage(image, maxDim);
      if(scaled) {
        CGImageRelease(image);
        image = scaled;
      }
    }
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
    BOOL written = cuWriteImage(image, file, png);
    CGImageRelease(image);
    if(!written) { reply(@{ @"ok": @NO, @"error": @"write_failed", @"tried": tried }); return; }
    reply(@{ @"ok": @YES, @"route": route, @"pixels": @{ @"w": @(w), @"h": @(h) }, @"on_current_space": onSpace ?: NSNull.null, @"tried": tried });
  } });
}
static void cuAgentStreamFrame(NSDictionary *req, void (^reply)(NSDictionary *)) {
  uint32_t wantWid = [req[@"window_id"] unsignedIntValue];
  NSInteger rawMax = [req[@"max_dimension"] integerValue];
  size_t maxDim = (rawMax >= 256 && rawMax <= 1280) ? (size_t)rawMax : 960;
  double quality = [req[@"quality"] isKindOfClass:NSNumber.class] ? fmax(0.35, fmin(0.9, [req[@"quality"] doubleValue])) : 0.68;
  NSString *ifNoneMatch = ([req[@"if_none_match"] isKindOfClass:NSString.class] && [req[@"if_none_match"] length]) ? req[@"if_none_match"] : nil;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
    NSString *revokeReason = nil;
    if(cuResidentStreamIsRevoked(&revokeReason)) {
      reply(@{ @"ok": @NO, @"error": [NSString stringWithFormat:@"sharing_stopped: %@; capture refused", revokeReason] });
      return;
    }
    if(cuScreenLocked()) { reply(@{ @"ok": @NO, @"error": @"screen_locked" }); return; }
    uint32_t streamWid = 0;
    pid_t streamPid = 0;
    BOOL streamActive = cuResidentStreamActiveTarget(&streamWid, &streamPid);
    uint32_t wid = wantWid ? wantWid : streamWid;
    if(!wid) { reply(@{ @"ok": @NO, @"error": @"no_window" }); return; }
    NSString *streamHash = cuResidentStreamFrameHash(wid, maxDim);
    if(ifNoneMatch && streamHash && [ifNoneMatch isEqualToString:streamHash]) {
      pid_t winPid = (streamActive && streamWid == wid) ? streamPid : 0;
      CGRect bounds = cuWindowBoundsByID(wid, &winPid);
      CGDirectDisplayID vdisp = 0;
      BOOL parked = cuContainerWindowParkedInfo(wid, &vdisp);
      reply(@{
        @"ok": @YES,
        @"unchanged": @YES,
        @"frame_hash": streamHash,
        @"window_id": @(wid),
        @"pid": @(winPid),
        @"frame": CGRectIsEmpty(bounds) ? NSNull.null : cuRectDict(bounds),
        @"parked": @(parked),
        @"virtual_display_id": @(vdisp),
        @"streaming": @(streamActive && streamWid == wid),
        @"source": @"stream",
      });
      return;
    }
    uint64_t streamSeq = 0;
    CGImageRef image = cuResidentStreamCopyFrameSeq(wid, &streamSeq);
    NSString *source = @"stream";
    NSString *frameHash = nil;
    if(image) {
      if(cuImageBlank(image)) {
        CGImageRelease(image);
        image = NULL;
      } else if(streamSeq > 0) {
        frameHash = [NSString stringWithFormat:@"s%u-%llu-%zu", wid, (unsigned long long)streamSeq, maxDim];
      }
    }
    if(!image) {
      if(!CGPreflightScreenCaptureAccess()) { reply(@{ @"ok": @NO, @"error": @"screen_recording_missing" }); return; }
      source = @"backing-store";
      image = cuHWCaptureWindow(wid);
      if(image) {
        BOOL blank = YES;
        uint64_t hval = 0;
        cuInspectImage(image, wid, maxDim, &blank, &hval);
        if(blank) {
          CGImageRelease(image);
          image = NULL;
        } else {
          frameHash = [NSString stringWithFormat:@"h%u-%zux%zu-%016llx", wid, CGImageGetWidth(image), CGImageGetHeight(image), (unsigned long long)hval];
        }
      }
    }
    if(!image) {
      source = @"sck";
      NSString *why = nil;
      if(@available(macOS 14.0, *)) image = cuSCKCaptureWindow(wid, &why);
      if(image) {
        BOOL blank = YES;
        uint64_t hval = 0;
        cuInspectImage(image, wid, maxDim, &blank, &hval);
        if(blank) {
          CGImageRelease(image);
          image = NULL;
        } else {
          frameHash = [NSString stringWithFormat:@"h%u-%zux%zu-%016llx", wid, CGImageGetWidth(image), CGImageGetHeight(image), (unsigned long long)hval];
        }
      }
    }
    if(!image) {
      cuContainerPruneDead();
      reply(@{ @"ok": @NO, @"error": @"frame_unavailable" });
      return;
    }
    if(ifNoneMatch && frameHash && [ifNoneMatch isEqualToString:frameHash]) {
      CGImageRelease(image);
      pid_t winPid = (streamActive && streamWid == wid) ? streamPid : 0;
      CGRect bounds = cuWindowBoundsByID(wid, &winPid);
      CGDirectDisplayID vdisp = 0;
      BOOL parked = cuContainerWindowParkedInfo(wid, &vdisp);
      reply(@{
        @"ok": @YES,
        @"unchanged": @YES,
        @"frame_hash": frameHash,
        @"window_id": @(wid),
        @"pid": @(winPid),
        @"frame": CGRectIsEmpty(bounds) ? NSNull.null : cuRectDict(bounds),
        @"parked": @(parked),
        @"virtual_display_id": @(vdisp),
        @"streaming": @(streamActive && streamWid == wid),
        @"source": source,
      });
      return;
    }
    size_t pw = 0, ph = 0;
    NSData *jpeg = cuEncodeImageJPEGData(image, maxDim, quality, &pw, &ph);
    if(jpeg.length > 680000) jpeg = cuEncodeImageJPEGData(image, MIN(maxDim, (size_t)720), 0.52, &pw, &ph);
    CGImageRelease(image);
    if(!jpeg || !jpeg.length) { reply(@{ @"ok": @NO, @"error": @"encode_failed" }); return; }
    pid_t winPid = (streamActive && streamWid == wid) ? streamPid : 0;
    CGRect bounds = cuWindowBoundsByID(wid, &winPid);
    CGDirectDisplayID vdisp = 0;
    BOOL parked = cuContainerWindowParkedInfo(wid, &vdisp);
    reply(@{
      @"ok": @YES,
      @"unchanged": @NO,
      @"frame_hash": frameHash ?: @"",
      @"mime": @"image/jpeg",
      @"data": [jpeg base64EncodedStringWithOptions:0],
      @"pixels": @{ @"w": @(pw), @"h": @(ph) },
      @"window_id": @(wid),
      @"pid": @(winPid),
      @"frame": CGRectIsEmpty(bounds) ? NSNull.null : cuRectDict(bounds),
      @"parked": @(parked),
      @"virtual_display_id": @(vdisp),
      @"streaming": @(streamActive && streamWid == wid),
      @"source": source,
    });
  } });
}
static void cuAgentWrite(NSDictionary *message) {
  NSData *data = cuJSON(message, nil);
  if(!data) return;
  dispatch_async(cuAgentWriteQ, ^{
    fwrite(data.bytes, 1, data.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
  });
}
static NSMutableDictionary<NSNumber *, NSProgress *> *cuCommandJobs;
static void cuAgentExecute(NSDictionary *req, void (^reply)(NSDictionary *)) {
  NSNumber *rid=req[@"id"];
  NSString *tool=req[@"tool"];
  NSDictionary *args=req[@"args"];
  if(![rid isKindOfClass:NSNumber.class] || ![tool isKindOfClass:NSString.class] || ![args isKindOfClass:NSDictionary.class] ||
      [args[@"input_lease"] boolValue] || ([tool isEqual:@"key_event"] && [args[@"down"] boolValue])) {
    reply(@{@"ok":@NO,@"error":@"args: persistent commands require valid arguments and cannot own held input"}); return;
  }
  NSProgress *progress=[NSProgress progressWithTotalUnitCount:1];
  @synchronized(cuAgentLock) {
    if(cuCommandJobs.count>=64 || cuCommandJobs[rid]) { reply(@{@"ok":@NO,@"error":@"input_busy: the native command queue is full or this request already exists"}); return; }
    cuCommandJobs[rid]=progress;
  }
  dispatch_async(cuCommandQ, ^{ @autoreleasepool {
    cuCommandProgress=progress;
    NSDictionary *body;
    @try {
      cuCheckCancelled();
      NSString *revokeReason = nil;
      if(![tool isEqual:@"agent_cursor"] && ![tool isEqual:@"input_capabilities"] && ![tool isEqual:@"permissions"] && ![tool isEqual:@"displays"] && ![tool isEqual:@"list_apps"] && cuResidentStreamIsRevoked(&revokeReason)) {
        @throw [NSException exceptionWithName:@"sharing_stopped" reason:[NSString stringWithFormat:@"sharing_stopped: %@; no input was sent", revokeReason] userInfo:nil];
      }
      NSMutableDictionary *input=[args mutableCopy]; input[@"owner_pipe"]=@NO;
      id result=execute(@{@"tool":tool,@"args":input});
      cuCheckCancelled();
      body=@{@"ok":@YES,@"data":result?:NSNull.null};
    } @catch(NSException *error) { body=@{@"ok":@NO,@"error":error.reason?:error.name}; }
    @finally {
      cuReleaseLease(); cuOwnerPipe=NO; cuCommandProgress=nil;
      @synchronized(cuAgentLock) { [cuCommandJobs removeObjectForKey:rid]; }
    }
    reply(body);
  } });
}
static void cuAgentHandle(NSDictionary *req) {
  id rid = req[@"id"] ?: NSNull.null;
  NSString *cmd = req[@"cmd"];
  void (^reply)(NSDictionary *) = ^(NSDictionary *body) {
    NSMutableDictionary *m = [body mutableCopy];
    m[@"id"] = rid;
    cuAgentWrite(m);
  };
  @try {
    if([cmd isEqual:@"hello"]) {
      cuAgentResolve();
      reply(@{ @"ok": @YES, @"agent": @1, @"capture": @1, @"native_rpc": @1, @"container": @1, @"virtual_display": @(NSClassFromString(@"CGVirtualDisplay") != nil ? 1 : 0), @"window_stream": @1, @"stream_frame": @1, @"pid": @(getpid()), @"key_focus_guard": @(cuStealFocus && cuReleaseFocus && cuMainConn && cuKeyFocus ? 1 : 0),
               @"display_awake": @(cuPMCreate ? 1 : 0), @"accessibility": @(AXIsProcessTrusted()) });
    } else if([cmd isEqual:@"status"]) {
      NSDictionary *live = @{ @"screen_locked": @(cuScreenLocked()), @"front_pid": @(cuAgentFrontPid()), @"key_focus_pid": @(cuAgentKeyFocusPid()) };
      NSMutableDictionary *body = [@{ @"ok": @YES } mutableCopy];
      [body addEntriesFromDictionary:live];
      @synchronized(cuAgentLock) {
        [body addEntriesFromDictionary:@{ @"display_awake": @(cuAwakeId != 0), @"released": @(cuReleased), @"missed": @(cuMissed), @"reverted": @(cuReverted), @"restored": @(cuRestored) }];
      }
      reply(body);
    } else if([cmd isEqual:@"execute"]) cuAgentExecute(req, reply);
    else if([cmd isEqual:@"cancel"]) {
      @synchronized(cuAgentLock) { [cuCommandJobs[req[@"cancel_id"]] cancel]; }
      reply(@{@"ok":@YES});
    } else if([cmd isEqual:@"arm"]) cuAgentArm(req, reply);
    else if([cmd isEqual:@"settle"]) cuAgentSettle(req, reply);
    else if([cmd isEqual:@"wait_window"]) cuAgentWaitWindow(req, reply);
    else if([cmd isEqual:@"capture"]) cuAgentCapture(req, reply);
    else if([cmd isEqual:@"container_park"]) {
      dispatch_async(cuCommandQ, ^{ @autoreleasepool {
        @try { reply(cuContainerPark(req)); }
        @catch(NSException *e) { reply(@{ @"ok": @NO, @"error": e.reason ?: e.name }); }
      } });
    } else if([cmd isEqual:@"container_unpark"]) {
      dispatch_async(cuCommandQ, ^{ @autoreleasepool {
        @try { reply(cuContainerUnpark(req)); }
        @catch(NSException *e) { reply(@{ @"ok": @NO, @"error": e.reason ?: e.name }); }
      } });
    } else if([cmd isEqual:@"container_status"]) {
      dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
        @try { reply(cuContainerStatus()); }
        @catch(NSException *e) { reply(@{ @"ok": @NO, @"error": e.reason ?: e.name }); }
      } });
    } else if([cmd isEqual:@"container_close"]) {
      dispatch_async(cuCommandQ, ^{ @autoreleasepool {
        @try { cuContainerTeardownAll(); reply(@{ @"ok": @YES }); }
        @catch(NSException *e) { reply(@{ @"ok": @NO, @"error": e.reason ?: e.name }); }
      } });
    } else if([cmd isEqual:@"stream_attach"]) {
      cuResidentStreamAttach(req, reply);
    } else if([cmd isEqual:@"stream_detach"]) {
      cuResidentStreamDetachAsync(req, reply);
    } else if([cmd isEqual:@"stream_frame"]) {
      cuAgentStreamFrame(req, reply);
    } else if([cmd isEqual:@"intent"]) {
      @synchronized(cuAgentLock) { cuEpoch++; cuLate = nil; [cuWatches removeAllObjects]; }
      reply(@{ @"ok": @YES });
    } else reply(@{ @"ok": @NO, @"error": @"unknown_command" });
  } @catch(NSException *e) { reply(@{ @"ok": @NO, @"error": e.reason ?: e.name }); }
}
static int cuAgentMain(void) {
  signal(SIGTERM, SIG_IGN);
  signal(SIGINT, SIG_IGN);
  cuAgentLock = [NSObject new];
  cuCommandQ=dispatch_queue_create("net.codewhale.computer-use.native",DISPATCH_QUEUE_SERIAL);
  cuCommandJobs=[NSMutableDictionary dictionary];
  cuWatches = [NSMutableDictionary dictionary];
  cuAgentQ = dispatch_queue_create("net.codewhale.computer-use.agent", DISPATCH_QUEUE_SERIAL);
  cuAgentWriteQ = dispatch_queue_create("net.codewhale.computer-use.agent.write", DISPATCH_QUEUE_SERIAL);
  cuGuards = [NSMutableDictionary dictionary];
  cuAgentActions = [NSMutableDictionary dictionary];
  cuTargetTaps = [NSMutableDictionary dictionary];
  cuAgentResolve();
  cuContainerInit();
  fcntl(STDIN_FILENO, F_SETFL, fcntl(STDIN_FILENO, F_GETFL) | O_NONBLOCK);
  NSMutableData *buffer = [NSMutableData data];
  dispatch_source_t source = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
  __block BOOL shuttingDown = NO;
  void (^shutdown)(void)=^{
      if(shuttingDown) return;
      shuttingDown = YES;
      dispatch_source_cancel(source); cuCancelled=1;
      @synchronized(cuAgentLock) { for(NSProgress *job in cuCommandJobs.allValues) [job cancel]; }
      dispatch_async(cuCommandQ, ^{
        cuContainerTeardownAll();
        dispatch_async(dispatch_get_main_queue(), ^{
          @synchronized(cuAgentLock) { if(cuAwakeId && cuPMRelease) cuPMRelease(cuAwakeId); cuAwakeId=0; }
          cuRemoveTap(cuFrontTap);
          for(NSValue *v in cuTargetTaps.allValues) cuRemoveTap((CFMachPortRef)v.pointerValue);
          exit(0);
        });
      });
  };
  dispatch_source_t sigTerm = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
  dispatch_source_set_event_handler(sigTerm, shutdown);
  dispatch_resume(sigTerm);
  dispatch_source_t sigInt = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGINT, 0, dispatch_get_main_queue());
  dispatch_source_set_event_handler(sigInt, shutdown);
  dispatch_resume(sigInt);
  dispatch_source_set_event_handler(source, ^{ @autoreleasepool {
    uint8_t chunk[65536];
    ssize_t n = read(STDIN_FILENO, chunk, sizeof chunk);
    if(n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) { shutdown(); return; }
    if(n < 0) return;
    [buffer appendBytes:chunk length:(NSUInteger)n];
    if(buffer.length>16*1024*1024) { shutdown(); return; }
    while(YES) {
      NSRange nl = [buffer rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0, buffer.length)];
      if(nl.location == NSNotFound) break;
      NSData *line = [buffer subdataWithRange:NSMakeRange(0, nl.location)];
      [buffer replaceBytesInRange:NSMakeRange(0, nl.location + 1) withBytes:NULL length:0];
      id req = line.length ? [NSJSONSerialization JSONObjectWithData:line options:0 error:nil] : nil;
      if([req isKindOfClass:NSDictionary.class]) cuAgentHandle(req);
      else if(line.length) cuAgentWrite(@{ @"id": NSNull.null, @"ok": @NO, @"error": @"invalid_request" });
    }
  } });
  dispatch_resume(source);
  CFRunLoopTimerRef keepAlive = CFRunLoopTimerCreateWithHandler(NULL, CFAbsoluteTimeGetCurrent() + 1e9, 1e9, 0, 0, ^(CFRunLoopTimerRef t) {});
  CFRunLoopAddTimer(CFRunLoopGetMain(), keepAlive, kCFRunLoopCommonModes);
  while(YES) CFRunLoopRun();
  return 0;
}
int main(int argc, const char **argv){ @autoreleasepool {
  signal(SIGTERM,cuCancel); signal(SIGINT,cuCancel); signal(SIGPIPE,SIG_IGN);
  @try { if(argc!=2) @throw [NSException exceptionWithName:@"args" reason:@"expected one JSON argument" userInfo:nil];
    NSError *error=nil; id p=[NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:argv[1]] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:&error];
    if(![p isKindOfClass:NSDictionary.class]) @throw [NSException exceptionWithName:@"json" reason:@"invalid request" userInfo:nil];
    if([p[@"tool"] isEqual:@"agent"]) return cuAgentMain();
    id result=execute(p);
    if([p[@"args"][@"input_lease"] boolValue]) { NSMutableDictionary *ack=[result mutableCopy]; ack[@"input_lease"]=@YES; result=ack; }
    NSData *data=cuJSON(result,&error);
    if(!data) @throw [NSException exceptionWithName:@"json" reason:error.localizedDescription userInfo:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String); fflush(stdout);
    if([p[@"args"][@"input_lease"] boolValue]) cuWaitForLease();
    return 0;
  } @catch(NSException *e){ cuReleaseLease(); fprintf(stderr,"%s\n",e.reason.UTF8String); return 1; }
} }
