#import <ScreenCaptureKit/ScreenCaptureKit.h>

#define CU_CONTAINER_VENDOR_ID 0xC0DEu
#define CU_CONTAINER_PRODUCT_ID 0x0001u

@interface CUVirtualDisplayModeProxy : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)refreshRate;
@end

@interface CUVirtualDisplaySettingsProxy : NSObject
@property(nonatomic) unsigned int hiDPI;
@property(nonatomic, retain) NSArray *modes;
@end

@interface CUVirtualDisplayDescriptorProxy : NSObject
@property(nonatomic) unsigned int vendorID;
@property(nonatomic) unsigned int productID;
@property(nonatomic) unsigned int serialNum;
@property(nonatomic, retain) NSString *name;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) unsigned int maxPixelsWide;
@property(nonatomic) unsigned int maxPixelsHigh;
@property(nonatomic) CGPoint redPrimary;
@property(nonatomic) CGPoint greenPrimary;
@property(nonatomic) CGPoint bluePrimary;
@property(nonatomic) CGPoint whitePoint;
@property(nonatomic, retain) dispatch_queue_t queue;
@property(nonatomic, copy) void (^terminationHandler)(id, id);
@end

@interface CUVirtualDisplayProxy : NSObject
@property(nonatomic, readonly) CGDirectDisplayID displayID;
- (instancetype)initWithDescriptor:(CUVirtualDisplayDescriptorProxy *)descriptor;
- (BOOL)applySettings:(CUVirtualDisplaySettingsProxy *)settings;
@end

typedef int32_t (*cuCVLockFn)(void *, uint64_t);
typedef int32_t (*cuCVUnlockFn)(void *, uint64_t);
typedef void *(*cuCVBaseFn)(void *);
typedef size_t (*cuCVDimFn)(void *);

static cuCVLockFn cuCVLock;
static cuCVUnlockFn cuCVUnlock;
static cuCVBaseFn cuCVBase;
static cuCVDimFn cuCVWidth;
static cuCVDimFn cuCVHeight;
static cuCVDimFn cuCVBytesPerRow;

static BOOL cuResolveCoreVideo(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    void *cv = dlopen("/System/Library/Frameworks/CoreVideo.framework/CoreVideo", RTLD_LAZY);
    if(!cv) return;
    cuCVLock = (cuCVLockFn)dlsym(cv, "CVPixelBufferLockBaseAddress");
    cuCVUnlock = (cuCVUnlockFn)dlsym(cv, "CVPixelBufferUnlockBaseAddress");
    cuCVBase = (cuCVBaseFn)dlsym(cv, "CVPixelBufferGetBaseAddress");
    cuCVWidth = (cuCVDimFn)dlsym(cv, "CVPixelBufferGetWidth");
    cuCVHeight = (cuCVDimFn)dlsym(cv, "CVPixelBufferGetHeight");
    cuCVBytesPerRow = (cuCVDimFn)dlsym(cv, "CVPixelBufferGetBytesPerRow");
  });
  return cuCVLock && cuCVUnlock && cuCVBase && cuCVWidth && cuCVHeight && cuCVBytesPerRow;
}

static BOOL cuIsSharingIndicatorWindow(NSDictionary *w) {
  if(![w isKindOfClass:NSDictionary.class]) return NO;
  if([w[(__bridge NSString *)kCGWindowLayer] intValue] != 0) return NO;
  CGRect b = CGRectZero;
  if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(__bridge NSString *)kCGWindowBounds], &b)) return NO;
  if(b.size.width < 10 || b.size.height < 10 || b.size.width > 120 || b.size.height > 40) return NO;
  NSString *name = w[(__bridge NSString *)kCGWindowName];
  return [name isKindOfClass:NSString.class] && [name isEqual:@"Window"];
}

static id cuContainerDisplay = nil;
static CGDirectDisplayID cuContainerDisplayID = 0;
static NSMutableDictionary<NSNumber *, NSNumber *> *cuRetiredContainerDisplayIDs = nil;
static CGRect cuContainerBounds = { {0, 0}, {0, 0} };
static NSMutableDictionary<NSNumber *, NSMutableDictionary *> *cuParkedWindows = nil;
static NSObject *cuContainerLock = nil;
static dispatch_queue_t cuStreamCtrlQ = nil;
static dispatch_queue_t cuContainerOpsQ = nil;
static uint64_t cuStreamGen = 0;
static uint32_t cuContainerSerialSeq = 0;

static void cuContainerInit(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    cuContainerLock = [NSObject new];
    cuParkedWindows = [NSMutableDictionary dictionary];
    cuRetiredContainerDisplayIDs = [NSMutableDictionary dictionary];
    cuStreamCtrlQ = dispatch_queue_create("net.codewhale.computer-use.stream-ctrl", DISPATCH_QUEUE_SERIAL);
    cuContainerOpsQ = dispatch_queue_create("net.codewhale.computer-use.container-ops", DISPATCH_QUEUE_SERIAL);
  });
}

static void cuPruneRetiredDisplaysLocked(void) {
  if(!cuRetiredContainerDisplayIDs.count) return;
  double now = NSProcessInfo.processInfo.systemUptime;
  NSMutableArray *expired = [NSMutableArray array];
  for(NSNumber *key in cuRetiredContainerDisplayIDs) {
    CGDirectDisplayID did = key.unsignedIntValue;
    double retiredAt = [cuRetiredContainerDisplayIDs[key] doubleValue];
    if((!CGDisplayIsActive(did) && now - retiredAt > 1.0) || now - retiredAt > 15.0) {
      [expired addObject:key];
    }
  }
  for(NSNumber *key in expired) [cuRetiredContainerDisplayIDs removeObjectForKey:key];
}

static BOOL cuIsContainerDisplayID(CGDirectDisplayID did) {
  if(!did) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    cuPruneRetiredDisplaysLocked();
    if(cuContainerDisplayID && did == cuContainerDisplayID) return YES;
    if(cuRetiredContainerDisplayIDs[@(did)] != nil) return YES;
  }
  return CGDisplayVendorNumber(did) == CU_CONTAINER_VENDOR_ID && CGDisplayModelNumber(did) == CU_CONTAINER_PRODUCT_ID;
}

static BOOL cuIsRetiredContainerDisplayID(CGDirectDisplayID did) {
  if(!did) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    cuPruneRetiredDisplaysLocked();
    if(cuContainerDisplayID && did == cuContainerDisplayID) return NO;
    if(cuRetiredContainerDisplayIDs[@(did)] != nil) return YES;
  }
  return NO;
}

static double cuLastDisplaySyncAt = 0;
static CGDirectDisplayID cuEmptyBoundsDid = 0;
static double cuEmptyBoundsSince = 0;
static BOOL cuEmptyBoundsSynced = NO;
static uint64_t cuDisplayKeepaliveGen = 0;
static double cuDisplayKeepaliveUntil = 0;

static void cuSyncDisplayTable(void) {
  cuContainerInit();
  double now = NSProcessInfo.processInfo.systemUptime;
  @synchronized(cuContainerLock) {
    if(now - cuLastDisplaySyncAt < 0.25) return;
    cuLastDisplaySyncAt = now;
  }
  CGDisplayConfigRef syncCfg = NULL;
  if(CGBeginDisplayConfiguration(&syncCfg) == kCGErrorSuccess && syncCfg) {
    CGCompleteDisplayConfiguration(syncCfg, kCGConfigureForSession);
  }
}

static CGRect cuLiveDisplayBounds(CGDirectDisplayID did) {
  if(!did) return CGRectZero;
  cuContainerInit();
  CGRect b = CGDisplayBounds(did);
  if(!CGRectIsEmpty(b)) {
    @synchronized(cuContainerLock) {
      if(cuEmptyBoundsDid == did) {
        cuEmptyBoundsDid = 0;
        cuEmptyBoundsSince = 0;
        cuEmptyBoundsSynced = NO;
      }
    }
    return b;
  }
  if(!CGDisplayIsActive(did)) return b;
  BOOL shouldSync = NO;
  double now = NSProcessInfo.processInfo.systemUptime;
  @synchronized(cuContainerLock) {
    if(cuEmptyBoundsDid != did) {
      cuEmptyBoundsDid = did;
      cuEmptyBoundsSince = now;
      cuEmptyBoundsSynced = NO;
    } else if(!cuEmptyBoundsSynced && now - cuEmptyBoundsSince >= 0.15) {
      cuEmptyBoundsSynced = YES;
      shouldSync = YES;
    }
  }
  if(shouldSync) {
    cuSyncDisplayTable();
    b = CGDisplayBounds(did);
    if(!CGRectIsEmpty(b)) {
      @synchronized(cuContainerLock) {
        if(cuEmptyBoundsDid == did) {
          cuEmptyBoundsDid = 0;
          cuEmptyBoundsSince = 0;
          cuEmptyBoundsSynced = NO;
        }
      }
    }
  }
  return b;
}

static BOOL cuContainerContainsPoint(CGPoint p) {
  cuContainerInit();
  CGDirectDisplayID did = 0;
  @synchronized(cuContainerLock) {
    if(cuContainerDisplay && cuContainerDisplayID) did = cuContainerDisplayID;
  }
  if(!did || !CGDisplayIsActive(did)) return NO;
  CGRect live = cuLiveDisplayBounds(did);
  if(CGRectIsEmpty(live)) return NO;
  @synchronized(cuContainerLock) {
    if(cuContainerDisplayID == did) cuContainerBounds = live;
  }
  return CGRectContainsPoint(live, p);
}

static NSDictionary *cuRectDict(CGRect r) {
  return @{ @"x": @(r.origin.x), @"y": @(r.origin.y), @"w": @(r.size.width), @"h": @(r.size.height) };
}

static CGRect cuDictRect(NSDictionary *d) {
  if(![d isKindOfClass:NSDictionary.class]) return CGRectZero;
  return CGRectMake([d[@"x"] doubleValue], [d[@"y"] doubleValue], [d[@"w"] doubleValue], [d[@"h"] doubleValue]);
}

static void cuContainerDestroyDisplayLocked(void) {
  if(cuContainerDisplayID) {
    cuRetiredContainerDisplayIDs[@(cuContainerDisplayID)] = @(NSProcessInfo.processInfo.systemUptime);
  }
  cuDisplayKeepaliveGen++;
  cuDisplayKeepaliveUntil = 0;
  cuEmptyBoundsDid = 0;
  cuEmptyBoundsSince = 0;
  cuEmptyBoundsSynced = NO;
  cuContainerDisplay = nil;
  cuContainerDisplayID = 0;
  cuContainerBounds = CGRectZero;
}

static NSDictionary *cuWindowDictByID(uint32_t wid) {
  if(!wid) return nil;
  NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid));
  for(NSDictionary *info in list) {
    if([info[(__bridge NSString *)kCGWindowNumber] unsignedIntValue] == wid) return info;
  }
  return nil;
}

static BOOL cuWindowExistsByID(uint32_t wid) {
  return cuWindowDictByID(wid) != nil;
}

static BOOL cuIsAXWindowSharingIndicator(AXUIElementRef win, CGRect f, uint32_t wid) {
  if(wid > 0) {
    NSDictionary *cgInfo = cuWindowDictByID(wid);
    if(cgInfo && cuIsSharingIndicatorWindow(cgInfo)) return YES;
  }
  if(f.size.width >= 10 && f.size.height >= 10 && f.size.width <= 120 && f.size.height <= 40) {
    id title = attr(win, @"AXTitle");
    if([title isKindOfClass:NSString.class] && [title isEqual:@"Window"]) return YES;
  }
  return NO;
}

static void cuContainerPruneDeadLocked(BOOL allowDestroy) {
  if(cuParkedWindows.count > 0) {
    NSMutableArray *dead = [NSMutableArray array];
    for(NSNumber *key in cuParkedWindows) {
      NSDictionary *entry = cuParkedWindows[key];
      pid_t pid = [entry[@"pid"] intValue];
      uint32_t wid = [entry[@"window_id"] unsignedIntValue];
      NSRunningApplication *app = pid > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:pid] : nil;
      if(!app || app.terminated || !cuWindowExistsByID(wid)) {
        [dead addObject:key];
      }
    }
    for(NSNumber *key in dead) [cuParkedWindows removeObjectForKey:key];
  }
  BOOL keepAlive = cuDisplayKeepaliveUntil > 0 && NSProcessInfo.processInfo.systemUptime < cuDisplayKeepaliveUntil;
  if(allowDestroy && !keepAlive && cuParkedWindows.count == 0 && cuContainerDisplay) {
    cuContainerDestroyDisplayLocked();
  }
}

static void cuContainerPruneDead(void) {
  cuContainerInit();
  @synchronized(cuContainerLock) {
    cuContainerPruneDeadLocked(YES);
  }
}

static BOOL cuHasParkedWindowForPid(pid_t pid) {
  if(pid <= 0) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    if(!cuContainerDisplay || !cuContainerDisplayID) return NO;
    for(NSDictionary *entry in cuParkedWindows.allValues) {
      if([entry[@"pid"] intValue] == pid) return YES;
    }
  }
  return NO;
}

static BOOL cuIsWindowParkedForPid(uint32_t wid, pid_t pid) {
  if(!wid) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    NSDictionary *entry = cuParkedWindows[@(wid)];
    if(!entry) return NO;
    if(pid > 0 && [entry[@"pid"] intValue] != pid) return NO;
    return cuContainerDisplay != nil && cuContainerDisplayID != 0 && CGDisplayIsActive(cuContainerDisplayID);
  }
}

static uint32_t cuFirstParkedWindowForPid(pid_t pid) {
  if(pid <= 0) return 0;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    if(!cuContainerDisplay || !cuContainerDisplayID || !CGDisplayIsActive(cuContainerDisplayID)) return 0;
    for(NSDictionary *entry in cuParkedWindows.allValues) {
      if([entry[@"pid"] intValue] == pid) {
        uint32_t wid = [entry[@"window_id"] unsignedIntValue];
        if(wid > 0 && cuWindowExistsByID(wid)) return wid;
      }
    }
  }
  return 0;
}

static BOOL cuRectIntersectsPhysicalDisplay(CGRect r, CGDirectDisplayID vdispId) {
  if(CGRectIsEmpty(r)) return NO;
  uint32_t count = 0;
  CGGetActiveDisplayList(0, NULL, &count);
  CGDirectDisplayID active[count > 0 ? count : 1];
  if(count > 0) CGGetActiveDisplayList(count, active, &count);
  for(uint32_t i = 0; i < count; i++) {
    if(active[i] == vdispId || cuIsContainerDisplayID(active[i])) continue;
    CGRect pb = CGDisplayBounds(active[i]);
    if(CGRectIntersectsRect(r, pb)) return YES;
  }
  return NO;
}

static BOOL cuWindowFrameIsParkedInBounds(CGRect frame, CGRect vb, CGDirectDisplayID vdispId) {
  if(CGRectIsEmpty(frame) || CGRectIsEmpty(vb)) return NO;
  CGPoint center = CGPointMake(CGRectGetMidX(frame), CGRectGetMidY(frame));
  if(!CGRectContainsPoint(vb, center)) return NO;
  if(cuRectIntersectsPhysicalDisplay(frame, vdispId)) return NO;
  return YES;
}

static CGRect cuClampFrameToPhysicalDisplays(CGRect orig, CGDirectDisplayID vdispId) {
  uint32_t count = 0;
  CGGetActiveDisplayList(0, NULL, &count);
  CGDirectDisplayID active[count > 0 ? count : 1];
  if(count > 0) CGGetActiveDisplayList(count, active, &count);
  CGRect fallback = CGRectZero;
  BOOL haveFallback = NO;
  CGPoint center = CGPointMake(CGRectGetMidX(orig), CGRectGetMidY(orig));
  for(uint32_t i = 0; i < count; i++) {
    if(active[i] == vdispId || cuIsContainerDisplayID(active[i])) continue;
    CGRect pb = CGDisplayBounds(active[i]);
    if(CGRectIsEmpty(pb)) continue;
    if(!haveFallback || active[i] == CGMainDisplayID()) {
      fallback = pb;
      haveFallback = YES;
    }
    if(CGRectContainsPoint(pb, center)) {
      CGFloat w = MIN(orig.size.width, pb.size.width);
      CGFloat h = MIN(orig.size.height, pb.size.height);
      CGFloat x = MAX(pb.origin.x, MIN(orig.origin.x, CGRectGetMaxX(pb) - w));
      CGFloat y = MAX(pb.origin.y, MIN(orig.origin.y, CGRectGetMaxY(pb) - h));
      return CGRectMake(floor(x), floor(y), floor(w), floor(h));
    }
  }
  if(!haveFallback) return orig;
  CGFloat w = MIN(orig.size.width, MAX(200.0, fallback.size.width - 40.0));
  CGFloat h = MIN(orig.size.height, MAX(160.0, fallback.size.height - 80.0));
  CGFloat x = fallback.origin.x + MAX(20.0, (fallback.size.width - w) / 2.0);
  CGFloat y = fallback.origin.y + MAX(40.0, (fallback.size.height - h) / 2.0);
  return CGRectMake(floor(x), floor(y), floor(w), floor(h));
}

static CGRect cuContainerApplyFrameSafe(AXUIElementRef appEl, AXUIElementRef winEl, CGRect target, CGRect before, BOOL ignoreCancel, AXError *outPe, AXError *outSe) {
  CGRect after = before;
  AXError pe = kAXErrorFailure, se = kAXErrorFailure;
  BOOL wasEnhanced = NO;
  id enhanced = attr(appEl, @"AXEnhancedUserInterface");
  if([enhanced isKindOfClass:NSNumber.class] && [enhanced boolValue]) {
    wasEnhanced = (AXUIElementSetAttributeValue(appEl, CFSTR("AXEnhancedUserInterface"), kCFBooleanFalse) == kAXErrorSuccess);
  }
  @try {
    if(!ignoreCancel) cuCheckCancelled();
    CGPoint pt = target.origin;
    CGSize sz = target.size;
    AXValueRef pv = AXValueCreate(kAXValueCGPointType, &pt);
    if(pv) {
      pe = AXUIElementSetAttributeValue(winEl, kAXPositionAttribute, pv);
      CFRelease(pv);
    }
    if(fabs(target.size.width - before.size.width) >= 1.0 || fabs(target.size.height - before.size.height) >= 1.0) {
      AXValueRef sv = AXValueCreate(kAXValueCGSizeType, &sz);
      if(sv) {
        se = AXUIElementSetAttributeValue(winEl, kAXSizeAttribute, sv);
        CFRelease(sv);
      }
      if(pe == kAXErrorSuccess) {
        AXValueRef pv2 = AXValueCreate(kAXValueCGPointType, &pt);
        if(pv2) {
          AXUIElementSetAttributeValue(winEl, kAXPositionAttribute, pv2);
          CFRelease(pv2);
        }
      }
    } else {
      se = kAXErrorSuccess;
    }
    for(int step = 0; step < 10; step++) {
      if(!ignoreCancel) cuCheckCancelled();
      usleep(40000);
      if(cuFrame(winEl, &after)) {
        if(fabs(after.origin.x - target.origin.x) < 2.0 && fabs(after.origin.y - target.origin.y) < 2.0 &&
           fabs(after.size.width - target.size.width) < 2.0 && fabs(after.size.height - target.size.height) < 2.0) {
          break;
        }
      }
      if(step == 3 && pe == kAXErrorSuccess) {
        AXValueRef pv3 = AXValueCreate(kAXValueCGPointType, &pt);
        if(pv3) {
          AXUIElementSetAttributeValue(winEl, kAXPositionAttribute, pv3);
          CFRelease(pv3);
        }
      }
    }
    cuFrame(winEl, &after);
  } @catch(NSException *e) {
    if(!ignoreCancel && [e.name isEqual:@"cancelled"]) @throw;
    after = before;
  } @finally {
    if(wasEnhanced) AXUIElementSetAttributeValue(appEl, CFSTR("AXEnhancedUserInterface"), kCFBooleanTrue);
  }
  if(outPe) *outPe = pe;
  if(outSe) *outSe = se;
  return after;
}

static BOOL cuVirtualDisplayBlockedByMirror(BOOL isMirrored, NSString *allowEnv) {
  return isMirrored && ![allowEnv isEqualToString:@"1"];
}

static BOOL cuContainerUnbranded(void) {
  NSString *env = [NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_UNBRANDED"];
  if(env.length) {
    NSString *lower = [[env stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) return NO;
  }
  NSString *demoEnv = [NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_DEMO_MODE"];
  BOOL demoExplicitOff = NO;
  if(demoEnv.length) {
    NSString *lower = [[demoEnv stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) demoExplicitOff = YES;
  }
  NSString *dir = [NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_STATE_DIR"];
  if(!dir.length) dir = [NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu"];
  NSData *data = [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"settings.json"]];
  if(!data) return NO;
  NSDictionary *parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if(![parsed isKindOfClass:NSDictionary.class]) return NO;
  return ([parsed[@"unbranded"] isKindOfClass:NSNumber.class] && [parsed[@"unbranded"] boolValue])
    || (!demoExplicitOff && [parsed[@"demoMode"] isKindOfClass:NSNumber.class] && [parsed[@"demoMode"] boolValue]);
}

static BOOL cuContainerEnsureDisplay(CGDirectDisplayID *outDid, CGRect *outBounds, NSString **why) {
  cuContainerInit();
  NSString *allowMirror = [NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_VIRTUAL_ALLOW_MIRRORED"];
  if(cuVirtualDisplayBlockedByMirror(CGDisplayIsInMirrorSet(CGMainDisplayID()), allowMirror)) {
    if(why) *why = @"mirrored_display_active";
    return NO;
  }
  CGDirectDisplayID existingDid = 0;
  @synchronized(cuContainerLock) {
    if(cuContainerDisplay && cuContainerDisplayID) existingDid = cuContainerDisplayID;
  }
  if(existingDid && CGDisplayIsActive(existingDid)) {
    CGRect live = cuLiveDisplayBounds(existingDid);
    if(!CGRectIsEmpty(live)) {
      @synchronized(cuContainerLock) {
        if(cuContainerDisplayID == existingDid) cuContainerBounds = live;
      }
      if(outDid) *outDid = existingDid;
      if(outBounds) *outBounds = live;
      return YES;
    }
  }
  @synchronized(cuContainerLock) {
    cuContainerDestroyDisplayLocked();
  }
  Class descCls = NSClassFromString(@"CGVirtualDisplayDescriptor");
  Class setCls = NSClassFromString(@"CGVirtualDisplaySettings");
  Class modeCls = NSClassFromString(@"CGVirtualDisplayMode");
  Class dispCls = NSClassFromString(@"CGVirtualDisplay");
  if(!descCls || !setCls || !modeCls || !dispCls) {
    if(why) *why = @"CGVirtualDisplay is unavailable on this macOS version";
    return NO;
  }

  uint32_t count = 0;
  CGGetActiveDisplayList(0, NULL, &count);
  CGDirectDisplayID active[count > 0 ? count : 1];
  if(count > 0) CGGetActiveDisplayList(count, active, &count);
  CGRect phys[count > 0 ? count : 1];
  uint32_t physCount = 0;
  for(uint32_t i = 0; i < count; i++) {
    if(cuIsContainerDisplayID(active[i])) continue;
    CGRect b = CGDisplayBounds(active[i]);
    if(!CGRectIsEmpty(b)) phys[physCount++] = b;
  }
  if(physCount == 0) {
    phys[0] = CGDisplayBounds(CGMainDisplayID());
    physCount = 1;
  }

  id created = nil;
  CGDirectDisplayID did = 0;
  for(int attempt = 0; attempt < 5 && !created; attempt++) {
    if(attempt > 0) usleep(200000);
    @autoreleasepool {
      uint32_t serial = (((uint32_t)getpid() & 0xFFFFu) << 16) | ((++cuContainerSerialSeq) & 0xFFFFu);
      if(serial == 0) serial = 1u;
      BOOL hiDpi = [[NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_VIRTUAL_HIDPI"] isEqualToString:@"1"];
      CUVirtualDisplayDescriptorProxy *desc = (CUVirtualDisplayDescriptorProxy *)[descCls new];
      desc.name = cuContainerUnbranded() ? @"App Container" : @"Codewhale Container";
      desc.maxPixelsWide = hiDpi ? 2880 : 1440;
      desc.maxPixelsHigh = hiDpi ? 1800 : 900;
      desc.sizeInMillimeters = CGSizeMake(344, 215);
      desc.vendorID = CU_CONTAINER_VENDOR_ID;
      desc.productID = CU_CONTAINER_PRODUCT_ID;
      desc.serialNum = serial;
      desc.redPrimary = CGPointMake(0.680, 0.320);
      desc.greenPrimary = CGPointMake(0.265, 0.690);
      desc.bluePrimary = CGPointMake(0.150, 0.060);
      desc.whitePoint = CGPointMake(0.3127, 0.3290);
      desc.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
      desc.terminationHandler = ^(id d, id err) {
        @synchronized(cuContainerLock) {
          if(cuContainerDisplay == d) {
            cuContainerDestroyDisplayLocked();
            cuContainerPruneDeadLocked(NO);
          }
        }
      };
      CUVirtualDisplayProxy *disp = [(CUVirtualDisplayProxy *)[dispCls alloc] initWithDescriptor:desc];
      if(!disp) continue;
      double virtualHz = 60.0;
      NSString *hzEnv = [NSProcessInfo.processInfo.environment objectForKey:@"CODEWHALE_CU_VIRTUAL_HZ"];
      if([hzEnv isKindOfClass:NSString.class] && hzEnv.length) {
        double parsedHz = [hzEnv doubleValue];
        if(isfinite(parsedHz) && parsedHz >= 15.0 && parsedHz <= 120.0) virtualHz = parsedHz;
      }
      CUVirtualDisplayModeProxy *mode = [(CUVirtualDisplayModeProxy *)[modeCls alloc] initWithWidth:1440 height:900 refreshRate:virtualHz];
      CUVirtualDisplaySettingsProxy *settings = (CUVirtualDisplaySettingsProxy *)[setCls new];
      settings.hiDPI = hiDpi ? 1 : 0;
      settings.modes = @[mode];
      if(![disp applySettings:settings]) {
        if(why) *why = @"failed to apply CGVirtualDisplay settings";
        return NO;
      }
      did = disp.displayID;
      created = disp;
    }
  }
  if(!created) {
    if(why) *why = @"failed to initialize CGVirtualDisplay";
    return NO;
  }
  if(!did) {
    if(why) *why = @"CGVirtualDisplay returned displayID 0";
    return NO;
  }
  CGRect initialBounds = CGRectZero;
  for(int i = 0; i < 30; i++) {
    if(CGDisplayIsActive(did)) {
      initialBounds = cuLiveDisplayBounds(did);
      if(!CGRectIsEmpty(initialBounds) && initialBounds.size.width >= 100 && initialBounds.size.height >= 100) break;
    }
    usleep(50000);
  }
  if(!CGDisplayIsActive(did) || CGRectIsEmpty(initialBounds)) {
    created = nil;
    if(why) *why = @"CGVirtualDisplay did not become active";
    return NO;
  }

  CGFloat vw = initialBounds.size.width > 1 ? initialBounds.size.width : 1440.0;
  CGFloat vh = initialBounds.size.height > 1 ? initialBounds.size.height : 900.0;
  CGFloat placeX = CGRectGetMaxX(phys[0]);
  CGFloat placeY = CGRectGetMaxY(phys[0]);
  BOOL placed = NO;
  for(uint32_t i = 0; i < physCount && !placed; i++) {
    CGRect anchor = phys[i];
    CGPoint candidates[4] = {
      CGPointMake(CGRectGetMaxX(anchor), CGRectGetMaxY(anchor)),
      CGPointMake(CGRectGetMaxX(anchor), anchor.origin.y - vh),
      CGPointMake(anchor.origin.x - vw, CGRectGetMaxY(anchor)),
      CGPointMake(anchor.origin.x - vw, anchor.origin.y - vh),
    };
    for(int c = 0; c < 4; c++) {
      CGRect cand = CGRectMake(candidates[c].x, candidates[c].y, vw, vh);
      BOOL overlaps = NO;
      for(uint32_t j = 0; j < physCount; j++) {
        if(CGRectIntersectsRect(cand, phys[j])) { overlaps = YES; break; }
      }
      if(!overlaps) {
        placeX = candidates[c].x;
        placeY = candidates[c].y;
        placed = YES;
        break;
      }
    }
  }

  for(int attempt = 0; attempt < 3; attempt++) {
    CGDisplayConfigRef cfg = NULL;
    if(CGBeginDisplayConfiguration(&cfg) != kCGErrorSuccess || !cfg) break;
    CGError cfgErr = CGConfigureDisplayOrigin(cfg, did, (int32_t)llround(placeX), (int32_t)llround(placeY));
    if(cfgErr == kCGErrorSuccess) {
      cfgErr = CGCompleteDisplayConfiguration(cfg, kCGConfigureForSession);
      if(cfgErr == kCGErrorSuccess) {
        usleep(120000);
        break;
      }
    } else {
      CGCancelDisplayConfiguration(cfg);
      cuSyncDisplayTable();
    }
    usleep(80000);
  }
  CGRect liveBounds = cuLiveDisplayBounds(did);
  for(int i = 0; i < 10 && CGRectIsEmpty(liveBounds); i++) {
    usleep(50000);
    liveBounds = cuLiveDisplayBounds(did);
  }
  if(CGRectIsEmpty(liveBounds)) {
    created = nil;
    if(why) *why = @"CGVirtualDisplay bounds unavailable";
    return NO;
  }
  @synchronized(cuContainerLock) {
    cuContainerDisplay = created;
    cuContainerDisplayID = did;
    [cuRetiredContainerDisplayIDs removeObjectForKey:@(did)];
    cuContainerBounds = liveBounds;
  }
  if(outDid) *outDid = did;
  if(outBounds) *outBounds = liveBounds;
  return YES;
}

static BOOL cuWindowIsFullscreen(AXUIElementRef win) {
  id fs = attr(win, @"AXFullScreen");
  return [fs isKindOfClass:NSNumber.class] && [fs boolValue];
}

static uint32_t cuWindowIdForAX(id w, pid_t pid) {
#ifdef CU_TEST
  if([w isKindOfClass:NSDictionary.class]) {
    id cid = ((NSDictionary *)w)[@"cg_window_id"];
    return [cid isKindOfClass:NSNumber.class] ? [cid unsignedIntValue] : 0;
  }
#endif
  uint32_t wid = 0;
  pid_t owner = 0;
  if(cuElementWindow(w, pid, &wid, &owner, NULL) && (owner == 0 || owner == pid)) return wid;
  return 0;
}

static NSArray *cuOrderedAXWindows(NSArray *rawWindows, pid_t pid) {
  if(rawWindows.count <= 1) return rawWindows ?: @[];
  NSMutableArray<NSDictionary *> *scored = [NSMutableArray arrayWithCapacity:rawWindows.count];
  for(NSUInteger i = 0; i < rawWindows.count; i++) {
    id w = rawWindows[i];
    AXUIElementRef ref = (__bridge AXUIElementRef)w;
    id minVal = attr(ref, @"AXMinimized");
    BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
    CGRect f = CGRectZero;
    BOOL hasFrame = cuFrame(ref, &f) && f.size.width >= 40 && f.size.height >= 40;
    uint32_t wid = cuWindowIdForAX(w, pid);
    BOOL isIndicator = hasFrame && cuIsAXWindowSharingIndicator(ref, f, wid);
    BOOL isStd = [attr(ref, @"AXSubrole") isEqual:@"AXStandardWindow"];
    BOOL isParked = wid > 0 && cuIsWindowParkedForPid(wid, pid);
    NSInteger tier = 2;
    if(!isMin && hasFrame && !isIndicator) tier = isStd ? 0 : 1;
    double area = hasFrame ? (double)f.size.width * (double)f.size.height : 0;
    [scored addObject:@{ @"win": w, @"tier": @(tier), @"parked": @(isParked), @"area": @(area), @"orig": @(i) }];
  }
  [scored sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
    NSInteger ta = [a[@"tier"] integerValue], tb = [b[@"tier"] integerValue];
    if(ta != tb) return ta < tb ? NSOrderedAscending : NSOrderedDescending;
    BOOL pa = [a[@"parked"] boolValue], pb = [b[@"parked"] boolValue];
    if(pa != pb) return pa ? NSOrderedAscending : NSOrderedDescending;
    double aa = [a[@"area"] doubleValue], ab = [b[@"area"] doubleValue];
    if(ta < 2 && fabs(aa - ab) > 1.0) return aa > ab ? NSOrderedAscending : NSOrderedDescending;
    NSUInteger oa = [a[@"orig"] unsignedIntegerValue], ob = [b[@"orig"] unsignedIntegerValue];
    return oa < ob ? NSOrderedAscending : (oa > ob ? NSOrderedDescending : NSOrderedSame);
  }];
  NSMutableArray *ordered = [NSMutableArray arrayWithCapacity:scored.count];
  for(NSDictionary *entry in scored) [ordered addObject:entry[@"win"]];
  return ordered;
}

static NSInteger cuResolveWindowIndex(NSArray *axWindows, pid_t pid, id windowIdArg) {
  if(![windowIdArg isKindOfClass:NSNumber.class]) return NSNotFound;
  double raw = [windowIdArg doubleValue];
  if(!isfinite(raw) || raw < 0 || raw != floor(raw)) return NSNotFound;
  if(raw < (double)axWindows.count) return (NSInteger)raw;
  if(raw <= (double)UINT32_MAX) {
    uint32_t targetWid = (uint32_t)raw;
    for(NSUInteger i = 0; i < axWindows.count; i++) {
      if(cuWindowIdForAX(axWindows[i], pid) == targetWid) return (NSInteger)i;
    }
  }
  return NSNotFound;
}

static id cuSelectPrimaryAXWindow(AXUIElementRef appEl, NSArray *wins, pid_t pid, uint32_t preferredWid, NSInteger *outIndex, uint32_t *outWid, CGRect *outFrame) {
  if(!wins.count) return nil;
  id mainWin = appEl ? attr(appEl, @"AXMainWindow") : nil;
  id focusedWin = appEl ? attr(appEl, @"AXFocusedWindow") : nil;

  id tier2Win = nil; NSInteger tier2Idx = NSNotFound; uint32_t tier2Wid = 0; CGRect tier2Frame = CGRectZero; double tier2Area = -1;
  id tier3Win = nil; NSInteger tier3Idx = NSNotFound; uint32_t tier3Wid = 0; CGRect tier3Frame = CGRectZero; NSInteger tier3Rank = -1; double tier3Area = -1;
  id tier4Win = nil; NSInteger tier4Idx = NSNotFound; uint32_t tier4Wid = 0; CGRect tier4Frame = CGRectZero; double tier4Area = -1;
  id noWidStdWin = nil; NSInteger noWidStdIdx = NSNotFound; CGRect noWidStdFrame = CGRectZero; double noWidStdArea = -1;
  id noWidAnyWin = nil; NSInteger noWidAnyIdx = NSNotFound; CGRect noWidAnyFrame = CGRectZero; double noWidAnyArea = -1;

  for(NSUInteger i = 0; i < wins.count; i++) {
    id w = wins[i];
    AXUIElementRef ref = (__bridge AXUIElementRef)w;
    id minVal = attr(ref, @"AXMinimized");
    BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
    if(isMin) continue;
    CGRect f = CGRectZero;
    if(!cuFrame(ref, &f) || f.size.width < 40 || f.size.height < 40) continue;
    uint32_t wid = cuWindowIdForAX(w, pid);
    if(cuIsAXWindowSharingIndicator(ref, f, wid)) continue;
    double area = (double)f.size.width * (double)f.size.height;
    if(preferredWid > 0 && wid == preferredWid) {
      if(outIndex) *outIndex = (NSInteger)i;
      if(outWid) *outWid = wid;
      if(outFrame) *outFrame = f;
      return w;
    }
    if(wid > 0 && cuIsWindowParkedForPid(wid, pid)) {
      if(!tier2Win || area > tier2Area) {
        tier2Win = w; tier2Idx = (NSInteger)i; tier2Wid = wid; tier2Frame = f; tier2Area = area;
      }
    }
    BOOL isStd = [attr(ref, @"AXSubrole") isEqual:@"AXStandardWindow"];
    if(wid > 0) {
      if(isStd) {
        id mainAttr = attr(ref, @"AXMain");
        id focAttr = attr(ref, @"AXFocused");
        BOOL isMain = ([mainAttr isKindOfClass:NSNumber.class] && [mainAttr boolValue])
          || (mainWin && CFEqual((__bridge CFTypeRef)mainWin, (__bridge CFTypeRef)w));
        BOOL isFocused = ([focAttr isKindOfClass:NSNumber.class] && [focAttr boolValue])
          || (focusedWin && CFEqual((__bridge CFTypeRef)focusedWin, (__bridge CFTypeRef)w));
        NSInteger rank = (isMain ? 2 : 0) + (isFocused ? 1 : 0);
        if(!tier3Win || rank > tier3Rank || (rank == tier3Rank && area > tier3Area)) {
          tier3Win = w; tier3Idx = (NSInteger)i; tier3Wid = wid; tier3Frame = f; tier3Rank = rank; tier3Area = area;
        }
      }
      if(!tier4Win || area > tier4Area) {
        tier4Win = w; tier4Idx = (NSInteger)i; tier4Wid = wid; tier4Frame = f; tier4Area = area;
      }
    } else {
      if(isStd && (!noWidStdWin || area > noWidStdArea)) {
        noWidStdWin = w; noWidStdIdx = (NSInteger)i; noWidStdFrame = f; noWidStdArea = area;
      }
      if(!noWidAnyWin || area > noWidAnyArea) {
        noWidAnyWin = w; noWidAnyIdx = (NSInteger)i; noWidAnyFrame = f; noWidAnyArea = area;
      }
    }
  }
  if(tier2Win) {
    if(outIndex) *outIndex = tier2Idx; if(outWid) *outWid = tier2Wid; if(outFrame) *outFrame = tier2Frame; return tier2Win;
  }
  if(tier3Win) {
    if(outIndex) *outIndex = tier3Idx; if(outWid) *outWid = tier3Wid; if(outFrame) *outFrame = tier3Frame; return tier3Win;
  }
  if(tier4Win) {
    if(outIndex) *outIndex = tier4Idx; if(outWid) *outWid = tier4Wid; if(outFrame) *outFrame = tier4Frame; return tier4Win;
  }
  if(noWidStdWin) {
    if(outIndex) *outIndex = noWidStdIdx; if(outWid) *outWid = 0; if(outFrame) *outFrame = noWidStdFrame; return noWidStdWin;
  }
  if(noWidAnyWin) {
    if(outIndex) *outIndex = noWidAnyIdx; if(outWid) *outWid = 0; if(outFrame) *outFrame = noWidAnyFrame; return noWidAnyWin;
  }
  return nil;
}

static id cuFindAXWindow(AXUIElementRef appEl, pid_t pid, uint32_t wantWid, CGRect fallbackFrame, BOOL includeMinimized, uint32_t *outWid) {
  NSArray *wins = attr(appEl, @"AXWindows") ?: @[];
  if(wantWid > 0) {
    for(id w in wins) {
      AXUIElementRef ref = (__bridge AXUIElementRef)w;
      CGRect f = CGRectZero;
      BOOL hasFrame = cuFrame(ref, &f);
      id minVal = attr(ref, @"AXMinimized");
      BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
      if(isMin && !includeMinimized) continue;
      uint32_t wid = cuWindowIdForAX(w, pid);
      if(!isMin && (!hasFrame || f.size.width < 40 || f.size.height < 40 || cuIsAXWindowSharingIndicator(ref, f, wid))) continue;
      if(wid == wantWid) {
        if(outWid) *outWid = wid;
        return w;
      }
    }
    if(!CGRectIsEmpty(fallbackFrame)) {
      for(id w in wins) {
        AXUIElementRef ref = (__bridge AXUIElementRef)w;
        CGRect f = CGRectZero;
        if(!cuFrame(ref, &f)) continue;
        id minVal = attr(ref, @"AXMinimized");
        BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
        if(isMin && !includeMinimized) continue;
        uint32_t wid = cuWindowIdForAX(w, pid);
        if(!isMin && cuIsAXWindowSharingIndicator(ref, f, wid)) continue;
        if(fabs(f.origin.x - fallbackFrame.origin.x) < 4 && fabs(f.origin.y - fallbackFrame.origin.y) < 4 &&
           fabs(f.size.width - fallbackFrame.size.width) < 4 && fabs(f.size.height - fallbackFrame.size.height) < 4) {
          if(outWid) *outWid = wid;
          return w;
        }
      }
    }
    return nil;
  }
  if(!CGRectIsEmpty(fallbackFrame)) {
    for(id w in wins) {
      AXUIElementRef ref = (__bridge AXUIElementRef)w;
      CGRect f = CGRectZero;
      if(!cuFrame(ref, &f)) continue;
      id minVal = attr(ref, @"AXMinimized");
      BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
      if(isMin && !includeMinimized) continue;
      uint32_t wid = cuWindowIdForAX(w, pid);
      if(!isMin && cuIsAXWindowSharingIndicator(ref, f, wid)) continue;
      if(fabs(f.origin.x - fallbackFrame.origin.x) < 4 && fabs(f.origin.y - fallbackFrame.origin.y) < 4 &&
         fabs(f.size.width - fallbackFrame.size.width) < 4 && fabs(f.size.height - fallbackFrame.size.height) < 4) {
        if(outWid) *outWid = wid;
        return w;
      }
    }
  }
  return cuSelectPrimaryAXWindow(appEl, wins, pid, 0, NULL, outWid, NULL);
}

static NSDictionary *cuContainerPark(NSDictionary *req) {
  cuContainerInit();
  pid_t pid = [req[@"pid"] intValue];
  uint32_t wantWid = [req[@"window_id"] unsignedIntValue];
  BOOL useVirtual = req[@"virtual_display"] == nil ? YES : [req[@"virtual_display"] boolValue];
  NSString *ownerId = [req[@"owner_id"] isKindOfClass:NSString.class] && [req[@"owner_id"] length] ? req[@"owner_id"] : nil;
  if(pid <= 0) return @{ @"ok": @NO, @"error": @"bad_args: pid required" };
  NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  for(int attempt = 0; (!app || app.terminated) && attempt < 5 && kill(pid, 0) == 0; attempt++) {
    usleep(40000);
    app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  }
  if(!app || app.terminated) return @{ @"ok": @NO, @"error": @"app_not_found" };
  if([app.bundleIdentifier isEqual:@"net.codewhale.computer-use"]) return @{ @"ok": @NO, @"error": @"protected_application" };

  AXUIElementRef appEl = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(appEl, 1.5);
  uint32_t wid = 0;
  @try {
    axPrepare(appEl);
    @synchronized(cuContainerLock) { cuContainerPruneDeadLocked(NO); }
    id winObj = cuFindAXWindow(appEl, pid, wantWid, CGRectZero, NO, &wid);
    if(!winObj && wantWid && useVirtual) winObj = cuFindAXWindow(appEl, pid, 0, CGRectZero, NO, &wid);
    if(!winObj) {
      @synchronized(cuContainerLock) {
        if(cuParkedWindows.count == 0) cuContainerDestroyDisplayLocked();
      }
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @0, @"mode": @"window", @"reason": @"no_window" };
    }
    AXUIElementRef winEl = (__bridge AXUIElementRef)winObj;
    CGRect before = CGRectZero;
    if(!cuFrame(winEl, &before)) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"reason": @"no_geometry" };
    }
    if(cuWindowIsFullscreen(winEl)) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(before), @"reason": @"fullscreen_window" };
    }
    if(!useVirtual) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(before) };
    }
    if(!wid) {
      for(int attempt = 0; attempt < 6 && !wid; attempt++) {
        cuCheckCancelled();
        usleep(40000);
        cuElementWindow(winObj, pid, &wid, NULL, NULL);
      }
    }
    if(!wid) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @0, @"mode": @"window", @"frame": cuRectDict(before), @"reason": @"window_id_unavailable" };
    }

    NSDictionary *alreadyParkedResp = nil;
    NSUInteger parkedCount = 0;
    @synchronized(cuContainerLock) {
      cuContainerPruneDeadLocked(NO);
      NSMutableDictionary *existing = cuParkedWindows[@(wid)];
      if(existing && cuContainerDisplay && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID)) {
        CGRect liveVb = cuLiveDisplayBounds(cuContainerDisplayID);
        if(!CGRectIsEmpty(liveVb)) cuContainerBounds = liveVb;
        if(cuWindowFrameIsParkedInBounds(before, cuContainerBounds, cuContainerDisplayID)) {
          if(ownerId) {
            NSMutableSet *owners = existing[@"owners"];
            if(!owners) { owners = [NSMutableSet set]; existing[@"owners"] = owners; }
            [owners addObject:ownerId];
          }
          existing[@"parked"] = cuRectDict(before);
          cuDisplayKeepaliveGen++;
          cuDisplayKeepaliveUntil = 0;
          alreadyParkedResp = @{ @"ok": @YES, @"parked": @YES, @"mode": @"virtual", @"window_id": @(wid),
                                 @"virtual_display_id": @(cuContainerDisplayID), @"virtual_bounds": cuRectDict(cuContainerBounds),
                                 @"orig_frame": existing[@"orig"], @"parked_frame": cuRectDict(before), @"already_parked": @YES };
        }
      }
      parkedCount = cuParkedWindows.count;
    }
    if(alreadyParkedResp) return alreadyParkedResp;

    CGDirectDisplayID vdispId = 0;
    CGRect vb = CGRectZero;
    NSString *why = nil;
    if(!cuContainerEnsureDisplay(&vdispId, &vb, &why)) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(before), @"reason": why ?: @"virtual_display_unavailable" };
    }
    CGFloat margin = 40.0;
    CGFloat maxW = MAX(200.0, vb.size.width - margin * 2.0);
    CGFloat maxH = MAX(160.0, vb.size.height - margin * 2.0);
    CGFloat w = MIN(before.size.width, maxW);
    CGFloat h = MIN(before.size.height, maxH);
    NSUInteger offset = (parkedCount % 4) * 28;
    CGFloat x = vb.origin.x + margin + offset;
    CGFloat y = vb.origin.y + margin + offset;
    if(x + w > CGRectGetMaxX(vb) - 16.0) x = MAX(vb.origin.x + 16.0, CGRectGetMaxX(vb) - w - 16.0);
    if(y + h > CGRectGetMaxY(vb) - 16.0) y = MAX(vb.origin.y + 16.0, CGRectGetMaxY(vb) - h - 16.0);
    CGRect dest = CGRectMake(floor(x), floor(y), floor(w), floor(h));
    AXError pe = kAXErrorFailure, se = kAXErrorFailure;
    CGRect after = cuContainerApplyFrameSafe(appEl, winEl, dest, before, NO, &pe, &se);
    if(!cuWindowFrameIsParkedInBounds(after, vb, vdispId) && CGDisplayIsActive(vdispId)) {
      usleep(120000);
      vb = cuLiveDisplayBounds(vdispId);
      @synchronized(cuContainerLock) {
        if(cuContainerDisplayID == vdispId && !CGRectIsEmpty(vb)) cuContainerBounds = vb;
      }
      x = vb.origin.x + margin + offset;
      y = vb.origin.y + margin + offset;
      if(x + w > CGRectGetMaxX(vb) - 16.0) x = MAX(vb.origin.x + 16.0, CGRectGetMaxX(vb) - w - 16.0);
      if(y + h > CGRectGetMaxY(vb) - 16.0) y = MAX(vb.origin.y + 16.0, CGRectGetMaxY(vb) - h - 16.0);
      dest = CGRectMake(floor(x), floor(y), floor(w), floor(h));
      after = cuContainerApplyFrameSafe(appEl, winEl, dest, before, NO, &pe, &se);
    }
    @synchronized(cuContainerLock) {
      if(!cuWindowFrameIsParkedInBounds(after, vb, vdispId)) {
        if(cuParkedWindows.count == 0) cuContainerDestroyDisplayLocked();
        return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(after), @"reason": @"window_refused_move" };
      }
      NSMutableDictionary *existing = cuParkedWindows[@(wid)];
      NSMutableSet *owners = existing[@"owners"] ? [existing[@"owners"] mutableCopy] : [NSMutableSet set];
      if(ownerId) [owners addObject:ownerId];
      NSDictionary *origDict = existing[@"orig"] ?: cuRectDict(before);
      cuParkedWindows[@(wid)] = [@{ @"window_id": @(wid), @"pid": @(pid), @"orig": origDict, @"parked": cuRectDict(after), @"owners": owners } mutableCopy];
      cuDisplayKeepaliveGen++;
      cuDisplayKeepaliveUntil = 0;
      return @{ @"ok": @YES, @"parked": @YES, @"mode": @"virtual", @"window_id": @(wid),
                @"virtual_display_id": @(vdispId), @"virtual_bounds": cuRectDict(vb),
                @"orig_frame": origDict, @"parked_frame": cuRectDict(after) };
    }
  } @catch(NSException *e) {
    @synchronized(cuContainerLock) {
      if(cuParkedWindows.count == 0) cuContainerDestroyDisplayLocked();
    }
    return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"reason": e.reason ?: @"park_exception" };
  } @finally {
    CFRelease(appEl);
  }
}

static NSDictionary *cuContainerUnpark(NSDictionary *req) {
  cuContainerInit();
  pid_t filterPid = [req[@"pid"] intValue];
  uint32_t filterWid = [req[@"window_id"] unsignedIntValue];
  int64_t keepTtlMs = 0;
  if([req[@"keep_display_ttl_ms"] isKindOfClass:NSNumber.class]) {
    double rawTtl = [req[@"keep_display_ttl_ms"] doubleValue];
    if(isfinite(rawTtl) && rawTtl > 0) keepTtlMs = (int64_t)fmin(60000.0, floor(rawTtl));
  }
  BOOL keepDisplay = [req[@"keep_display"] boolValue] || keepTtlMs > 0;
  NSString *ownerId = [req[@"owner_id"] isKindOfClass:NSString.class] && [req[@"owner_id"] length] ? req[@"owner_id"] : nil;
  BOOL force = [req[@"force"] boolValue] || (filterPid <= 0 && filterWid == 0);
  NSMutableArray *restored = [NSMutableArray array];
  NSMutableArray<NSDictionary *> *work = [NSMutableArray array];
  CGDirectDisplayID vdispId = 0;
  CGRect vb = CGRectZero;

  @synchronized(cuContainerLock) {
    if(cuContainerDisplay && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID)) {
      vdispId = cuContainerDisplayID;
      vb = cuLiveDisplayBounds(vdispId);
      if(!CGRectIsEmpty(vb)) cuContainerBounds = vb;
    }
    NSArray *keys = [cuParkedWindows.allKeys copy];
    for(NSNumber *key in keys) {
      NSMutableDictionary *entry = cuParkedWindows[key];
      pid_t pid = [entry[@"pid"] intValue];
      uint32_t wid = [entry[@"window_id"] unsignedIntValue];
      if(filterPid > 0 && pid != filterPid) continue;
      if(filterWid > 0 && wid != filterWid) continue;
      NSMutableSet *owners = entry[@"owners"];
      if(!force && ownerId && owners.count > 0) {
        if(![owners containsObject:ownerId]) continue;
        if(owners.count > 1) {
          [owners removeObject:ownerId];
          continue;
        }
      }
      [work addObject:@{ @"key": key, @"pid": @(pid), @"window_id": @(wid), @"orig": entry[@"orig"] ?: @{}, @"parked": entry[@"parked"] ?: @{} }];
    }
  }

  for(NSDictionary *item in work) {
    NSNumber *key = item[@"key"];
    pid_t pid = [item[@"pid"] intValue];
    uint32_t wid = [item[@"window_id"] unsignedIntValue];
    CGRect orig = cuDictRect(item[@"orig"]);
    CGRect parked = cuDictRect(item[@"parked"]);
    BOOL moved = NO;
    BOOL keepRecord = NO;
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    BOOL appAlive = app != nil && !app.terminated;
    BOOL winExists = appAlive && cuWindowExistsByID(wid);
    if(appAlive && winExists) {
      CGRect targetOrig = cuClampFrameToPhysicalDisplays(orig, vdispId);
      AXUIElementRef appEl = AXUIElementCreateApplication(pid);
      AXUIElementSetMessagingTimeout(appEl, 1.0);
      @try {
        axPrepare(appEl);
        uint32_t resolvedWid = 0;
        id winObj = cuFindAXWindow(appEl, pid, wid, parked, YES, &resolvedWid);
        if(!winObj && force && app.hidden) {
          [app unhide];
          usleep(80000);
          winObj = cuFindAXWindow(appEl, pid, wid, parked, YES, &resolvedWid);
        }
        if(winObj) {
          AXUIElementRef winEl = (__bridge AXUIElementRef)winObj;
          id minVal = attr(winEl, @"AXMinimized");
          BOOL wasMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
          if(wasMin) {
            AXUIElementSetAttributeValue(winEl, kAXMinimizedAttribute, kCFBooleanFalse);
            usleep(60000);
          }
          CGRect current = CGRectZero;
          if(cuFrame(winEl, &current)) {
            AXError pe = kAXErrorFailure, se = kAXErrorFailure;
            CGRect after = cuContainerApplyFrameSafe(appEl, winEl, targetOrig, current, YES, &pe, &se);
            CGRect liveVb = (vdispId && CGDisplayIsActive(vdispId)) ? cuLiveDisplayBounds(vdispId) : CGRectZero;
            if(CGRectIsEmpty(liveVb)) {
              moved = (pe == kAXErrorSuccess);
            } else {
              CGPoint center = CGPointMake(CGRectGetMidX(after), CGRectGetMidY(after));
              moved = !CGRectIsEmpty(after) && !CGRectContainsPoint(liveVb, center);
            }
          }
          if(!moved && !force) keepRecord = YES;
        } else if(!force) {
          keepRecord = YES;
        }
      } @catch(NSException *e) {
        moved = NO;
        if(!force && cuWindowExistsByID(wid)) keepRecord = YES;
      } @finally {
        CFRelease(appEl);
      }
    }
    @synchronized(cuContainerLock) {
      if(!keepRecord) [cuParkedWindows removeObjectForKey:key];
    }
    [restored addObject:@{ @"window_id": @(wid), @"pid": @(pid), @"restored": @(moved), @"removed": keepRecord ? @NO : @YES, @"kept": @(keepRecord), @"orig_frame": item[@"orig"] }];
  }

  BOOL vdispActive = NO;
  uint64_t ttlGen = 0;
  @synchronized(cuContainerLock) {
    cuContainerPruneDeadLocked(!keepDisplay);
    if(cuParkedWindows.count == 0) {
      if(!keepDisplay) {
        cuContainerDestroyDisplayLocked();
      } else if(keepTtlMs > 0 && cuContainerDisplay) {
        ttlGen = ++cuDisplayKeepaliveGen;
        cuDisplayKeepaliveUntil = NSProcessInfo.processInfo.systemUptime + ((double)keepTtlMs / 1000.0);
      }
    }
    vdispActive = (cuContainerDisplay != nil && cuContainerDisplayID != 0 && CGDisplayIsActive(cuContainerDisplayID));
  }
  if(ttlGen > 0 && keepTtlMs > 0) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, keepTtlMs * NSEC_PER_MSEC), cuContainerOpsQ, ^{ @autoreleasepool {
      @synchronized(cuContainerLock) {
        if(cuDisplayKeepaliveGen != ttlGen) return;
        cuDisplayKeepaliveUntil = 0;
        cuContainerPruneDeadLocked(YES);
        if(cuParkedWindows.count == 0 && cuContainerDisplay) {
          cuContainerDestroyDisplayLocked();
        }
      }
    } });
  }
  return @{ @"ok": @YES, @"restored": restored, @"virtual_display_active": @(vdispActive) };
}

API_AVAILABLE(macos(14.0))
@interface CUResidentStream : NSObject <SCStreamOutput, SCStreamDelegate>
@property(strong) SCStream *stream;
@property(assign) uint32_t windowID;
@property(assign) pid_t pid;
@property(assign) BOOL active;
@property(assign) BOOL revoked;
@property(copy) NSString *revokeReason;
@property(assign) double lastFrameAt;
@property(assign) uint64_t frameSeq;
@property(assign) CMSampleBufferRef latestSample;
@property(strong) dispatch_queue_t sampleQueue;
@end

@implementation CUResidentStream
- (instancetype)init {
  self = [super init];
  if(self) {
    _sampleQueue = dispatch_queue_create("net.codewhale.computer-use.stream", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}
- (void)dealloc {
  if(_latestSample) { CFRelease(_latestSample); _latestSample = NULL; }
}
- (void)clearSampleLocked {
  if(self.latestSample) { CFRelease(self.latestSample); self.latestSample = NULL; }
  self.lastFrameAt = 0;
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
  if(type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sampleBuffer)) return;
  NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, NO);
  if(!attachments.count) return;
  NSNumber *statusNum = attachments[0][SCStreamFrameInfoStatus];
  if(![statusNum isKindOfClass:NSNumber.class]) return;
  NSInteger status = [statusNum integerValue];
  if(status == SCFrameStatusIdle) {
    @synchronized(self) {
      if(self.stream == stream && self.active && self.latestSample) {
        self.lastFrameAt = NSProcessInfo.processInfo.systemUptime;
      }
    }
    return;
  }
  if(status != SCFrameStatusComplete) return;
  if(!CMSampleBufferGetImageBuffer(sampleBuffer)) return;
  @synchronized(self) {
    if(self.stream != stream) return;
    CFRetain(sampleBuffer);
    if(self.latestSample) CFRelease(self.latestSample);
    self.latestSample = sampleBuffer;
    self.lastFrameAt = NSProcessInfo.processInfo.systemUptime;
    self.frameSeq++;
  }
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  pid_t targetPid = 0;
  uint32_t targetWid = 0;
  @synchronized(self) {
    if(self.stream != stream) return;
    self.active = NO;
    targetPid = self.pid;
    targetWid = self.windowID;
    self.windowID = 0;
    self.pid = 0;
    self.stream = nil;
    [self clearSampleLocked];
  }
  NSRunningApplication *running = targetPid > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:targetPid] : nil;
  BOOL pidAlive = running != nil && !running.terminated;
  BOOL winAlive = targetWid > 0 && cuWindowExistsByID(targetWid);
  BOOL isUserStopped = error != nil
    && [error.domain isEqualToString:SCStreamErrorDomain]
    && error.code == SCStreamErrorUserStopped
    && pidAlive
    && winAlive
    && !cuScreenLocked();
  cuContainerInit();
  dispatch_queue_t q = cuCommandQ ?: cuContainerOpsQ;
  if(isUserStopped) {
    @synchronized(self) {
      self.revoked = YES;
      self.revokeReason = error.localizedDescription ?: @"Screen sharing stopped by user";
    }
    if(targetPid > 0 || targetWid > 0) {
      NSMutableDictionary *unparkReq = [NSMutableDictionary dictionary];
      unparkReq[@"force"] = @YES;
      if(targetPid > 0) unparkReq[@"pid"] = @(targetPid);
      if(targetWid > 0) unparkReq[@"window_id"] = @(targetWid);
      dispatch_async(q, ^{ @autoreleasepool {
        cuContainerUnpark(unparkReq);
      } });
    }
  } else {
    dispatch_async(q, ^{ @autoreleasepool {
      cuContainerPruneDead();
    } });
  }
}
- (NSString *)frameHashForWindow:(uint32_t)wid maxDim:(size_t)maxDim maxAge:(double)maxAge {
  @synchronized(self) {
    if(!self.active || self.windowID != wid || !self.latestSample || self.frameSeq == 0) return nil;
    if(NSProcessInfo.processInfo.systemUptime - self.lastFrameAt > maxAge) return nil;
    return [NSString stringWithFormat:@"s%u-%llu-%zu", wid, (unsigned long long)self.frameSeq, maxDim];
  }
}
- (CGImageRef)copyLatestImageForWindow:(uint32_t)wid maxAge:(double)maxAge outFrameSeq:(uint64_t *)outSeq {
  if(!cuResolveCoreVideo()) return NULL;
  CMSampleBufferRef sample = NULL;
  uint64_t seq = 0;
  @synchronized(self) {
    if(!self.active || self.windowID != wid || !self.latestSample) return NULL;
    if(NSProcessInfo.processInfo.systemUptime - self.lastFrameAt > maxAge) return NULL;
    sample = (CMSampleBufferRef)CFRetain(self.latestSample);
    seq = self.frameSeq;
  }
  if(!sample) return NULL;
  void *buf = CMSampleBufferGetImageBuffer(sample);
  CGImageRef img = NULL;
  if(buf && cuCVLock(buf, 1) == 0) {
    void *base = cuCVBase(buf);
    size_t w = cuCVWidth(buf);
    size_t h = cuCVHeight(buf);
    size_t bpr = cuCVBytesPerRow(buf);
    if(base && w > 0 && h > 0 && bpr >= w * 4) {
      CFDataRef bytes = CFDataCreate(NULL, (const UInt8 *)base, (CFIndex)(bpr * h));
      if(bytes) {
        CGDataProviderRef provider = CGDataProviderCreateWithCFData(bytes);
        CFRelease(bytes);
        if(provider) {
          CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
          img = CGImageCreate(w, h, 8, 32, bpr, rgb, (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst), provider, NULL, true, kCGRenderingIntentDefault);
          CGColorSpaceRelease(rgb);
          CGDataProviderRelease(provider);
        }
      }
    }
    cuCVUnlock(buf, 1);
  }
  CFRelease(sample);
  if(img && outSeq) *outSeq = seq;
  return img;
}
- (CGImageRef)copyLatestImageForWindow:(uint32_t)wid maxAge:(double)maxAge {
  return [self copyLatestImageForWindow:wid maxAge:maxAge outFrameSeq:NULL];
}
@end

static id cuResidentStreamObj = nil;

static id cuGetResidentStream(void) {
  if(@available(macOS 14.0, *)) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      cuResidentStreamObj = [CUResidentStream new];
    });
    return cuResidentStreamObj;
  }
  return nil;
}

static NSDictionary *cuResidentStreamStatus(void) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    @synchronized(rs) {
      return @{ @"active": @(rs.active), @"window_id": @(rs.windowID), @"pid": @(rs.pid),
                @"revoked": @(rs.revoked), @"revoke_reason": rs.revokeReason ?: NSNull.null };
    }
  }
  return @{ @"active": @NO, @"window_id": @0, @"pid": @0, @"revoked": @NO, @"revoke_reason": NSNull.null };
}

static BOOL cuResidentStreamIsRevoked(NSString **reasonOut) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    @synchronized(rs) {
      if(rs.revoked) {
        if(reasonOut) *reasonOut = rs.revokeReason ?: @"Screen sharing was stopped by the user";
        return YES;
      }
    }
  }
  return NO;
}

static NSString *cuResidentStreamFrameHash(uint32_t wid, size_t maxDim) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    return [rs frameHashForWindow:wid maxDim:maxDim maxAge:2.0];
  }
  return nil;
}

static CGImageRef cuResidentStreamCopyFrameSeq(uint32_t wid, uint64_t *outSeq) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    return [rs copyLatestImageForWindow:wid maxAge:2.0 outFrameSeq:outSeq];
  }
  return NULL;
}

static CGImageRef cuResidentStreamCopyFrame(uint32_t wid) {
  return cuResidentStreamCopyFrameSeq(wid, NULL);
}

static void cuResidentStreamDetachOnCtrlQueue(uint32_t filterWid, BOOL clearRevoked) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    SCStream *old = nil;
    @synchronized(rs) {
      if(filterWid > 0 && rs.windowID != filterWid) {
        if(clearRevoked) { rs.revoked = NO; rs.revokeReason = nil; }
        return;
      }
      cuStreamGen++;
      old = rs.stream;
      rs.active = NO;
      if(clearRevoked) { rs.revoked = NO; rs.revokeReason = nil; }
      rs.windowID = 0;
      rs.pid = 0;
      rs.stream = nil;
      [rs clearSampleLocked];
    }
    if(old) {
      [old removeStreamOutput:rs type:SCStreamOutputTypeScreen error:nil];
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      [old stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_semaphore_signal(sem); }];
      dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
    }
  }
}

static void cuResidentStreamDetachAsync(NSDictionary *req, void (^reply)(NSDictionary *)) {
  cuContainerInit();
  uint32_t filterWid = [req[@"window_id"] unsignedIntValue];
  BOOL clearRevoked = [req[@"clear_revoked"] boolValue];
  dispatch_async(cuStreamCtrlQ, ^{ @autoreleasepool {
    cuResidentStreamDetachOnCtrlQueue(filterWid, clearRevoked);
    if(reply) reply(@{ @"ok": @YES });
  } });
}

static void cuResidentStreamAttach(NSDictionary *req, void (^reply)(NSDictionary *)) {
  cuContainerInit();
  if(@available(macOS 14.0, *)) {
    uint32_t wid = [req[@"window_id"] unsignedIntValue];
    pid_t pid = [req[@"pid"] intValue];
    if(!wid) { reply(@{ @"ok": @NO, @"error": @"bad_args: window_id required" }); return; }
    if(!CGPreflightScreenCaptureAccess()) {
      reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": @"screen_recording_missing" });
      return;
    }
    dispatch_async(cuStreamCtrlQ, ^{ @autoreleasepool {
      CUResidentStream *rs = cuGetResidentStream();
      uint64_t myGen = 0;
      @synchronized(rs) {
        if(rs.revoked) {
          reply(@{ @"ok": @NO, @"error": [NSString stringWithFormat:@"sharing_stopped: %@; no input was sent", rs.revokeReason ?: @"Screen sharing was stopped by the user"] });
          return;
        }
        if(rs.active && rs.windowID == wid) {
          reply(@{ @"ok": @YES, @"streaming": @YES, @"window_id": @(wid), @"already_active": @YES });
          return;
        }
      }
      cuResidentStreamDetachOnCtrlQueue(0, NO);
      @synchronized(rs) { myGen = ++cuStreamGen; }

      __block SCShareableContent *content = nil;
      __block NSError *err = nil;
      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:NO completionHandler:^(SCShareableContent *c, NSError *e) {
        content = c; err = e; dispatch_semaphore_signal(sem);
      }];
      if(dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC)) != 0 || !content) {
        reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": err.localizedDescription ?: @"shareable_content_unavailable" });
        return;
      }
      SCWindow *target = nil;
      for(SCWindow *w in content.windows) {
        if(w.windowID == wid) { target = w; break; }
      }
      if(!target) {
        reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": @"window_not_in_sck" });
        return;
      }
      SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:target];
      SCStreamConfiguration *cfg = [SCStreamConfiguration new];
      CGFloat scale = filter.pointPixelScale > 0 ? filter.pointPixelScale : 1.0;
      CGRect rect = filter.contentRect;
      if(rect.size.width < 1 || rect.size.height < 1) rect = target.frame;
      size_t pw = (size_t)MAX(2, llround(rect.size.width * scale));
      size_t ph = (size_t)MAX(2, llround(rect.size.height * scale));
      if(pw > 1280 || ph > 1280) {
        double down = 1280.0 / (double)MAX(pw, ph);
        pw = (size_t)MAX(2, llround((double)pw * down));
        ph = (size_t)MAX(2, llround((double)ph * down));
      }
      cfg.width = pw;
      cfg.height = ph;
      cfg.pixelFormat = 'BGRA';
      cfg.minimumFrameInterval = CMTimeMake(1, 6);
      cfg.queueDepth = 2;
      cfg.showsCursor = NO;
      cfg.capturesAudio = NO;
      cfg.ignoreShadowsSingleWindow = YES;
      SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:rs];
      NSError *addErr = nil;
      if(![stream addStreamOutput:rs type:SCStreamOutputTypeScreen sampleHandlerQueue:rs.sampleQueue error:&addErr]) {
        reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": addErr.localizedDescription ?: @"add_output_failed" });
        return;
      }
      @synchronized(rs) {
        if(rs.revoked) {
          NSString *why = rs.revokeReason ?: @"Screen sharing was stopped by the user";
          reply(@{ @"ok": @NO, @"error": [NSString stringWithFormat:@"sharing_stopped: %@; no input was sent", why] });
          return;
        }
        if(cuStreamGen != myGen) {
          reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": @"stream_superseded" });
          return;
        }
        rs.stream = stream;
        rs.windowID = wid;
        rs.pid = pid > 0 ? pid : target.owningApplication.processID;
      }
      __block NSError *startErr = nil;
      __block BOOL abandoned = NO;
      [stream startCaptureWithCompletionHandler:^(NSError *e) {
        BOOL shouldStop = NO;
        @synchronized(rs) {
          startErr = e;
          shouldStop = abandoned && !e;
        }
        if(shouldStop) {
          [stream removeStreamOutput:rs type:SCStreamOutputTypeScreen error:nil];
          [stream stopCaptureWithCompletionHandler:^(NSError *se) {}];
        }
        dispatch_semaphore_signal(sem);
      }];
      BOOL timedOut = (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC)) != 0);
      BOOL ok = NO;
      NSError *capturedErr = nil;
      BOOL wasRevoked = NO;
      NSString *revokeWhy = nil;
      @synchronized(rs) {
        capturedErr = startErr;
        wasRevoked = rs.revoked;
        revokeWhy = rs.revokeReason;
        if(!timedOut && !capturedErr && rs.stream == stream && cuStreamGen == myGen && !rs.revoked) {
          rs.active = YES;
          ok = YES;
        } else {
          abandoned = YES;
          if(rs.stream == stream) {
            rs.stream = nil;
            rs.active = NO;
            rs.windowID = 0;
            rs.pid = 0;
          }
        }
      }
      if(!ok) {
        [stream removeStreamOutput:rs type:SCStreamOutputTypeScreen error:nil];
        [stream stopCaptureWithCompletionHandler:^(NSError *e) {}];
        if(wasRevoked) {
          reply(@{ @"ok": @NO, @"error": [NSString stringWithFormat:@"sharing_stopped: %@; no input was sent", revokeWhy ?: @"Screen sharing was stopped by the user"] });
        } else {
          reply(@{ @"ok": @YES, @"streaming": @NO, @"window_id": @(wid), @"reason": timedOut ? @"stream_start_timeout" : (capturedErr.localizedDescription ?: @"stream_start_failed") });
        }
        return;
      }
      reply(@{ @"ok": @YES, @"streaming": @YES, @"window_id": @(wid), @"pid": @(pid > 0 ? pid : target.owningApplication.processID) });
    } });
  } else {
    reply(@{ @"ok": @YES, @"streaming": @NO, @"reason": @"needs_macos_14" });
  }
}

static BOOL cuResidentStreamActiveTarget(uint32_t *outWid, pid_t *outPid) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    @synchronized(rs) {
      if(rs.active && rs.windowID > 0) {
        if(outWid) *outWid = rs.windowID;
        if(outPid) *outPid = rs.pid;
        return YES;
      }
    }
  }
  return NO;
}

static BOOL cuContainerWindowParkedInfo(uint32_t wid, CGDirectDisplayID *outDisp) {
  if(!wid) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    BOOL p = cuParkedWindows[@(wid)] != nil && cuContainerDisplay != nil && cuContainerDisplayID != 0 && CGDisplayIsActive(cuContainerDisplayID);
    if(outDisp) *outDisp = p ? cuContainerDisplayID : 0;
    return p;
  }
}

static CGRect cuWindowBoundsByID(uint32_t wid, pid_t *outPid) {
  if(!wid) return CGRectZero;
  NSArray *list = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid));
  for(NSDictionary *info in list) {
    if([info[(__bridge NSString *)kCGWindowNumber] unsignedIntValue] == wid) {
      if(outPid) *outPid = [info[(__bridge NSString *)kCGWindowOwnerPID] intValue];
      CGRect out = CGRectZero;
      if(CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info[(__bridge NSString *)kCGWindowBounds], &out)) return out;
    }
  }
  return CGRectZero;
}

static NSData *cuEncodeImageJPEGData(CGImageRef image, size_t maxDim, double quality, size_t *outW, size_t *outH) {
  if(!image) return nil;
  size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  if(!w || !h) return nil;
  CGImageRef src = image;
  CGImageRef scaled = NULL;
  if(maxDim >= 128 && (w > maxDim || h > maxDim)) {
    double ratio = (double)maxDim / (double)(w > h ? w : h);
    size_t nw = MAX((size_t)2, (size_t)llround((double)w * ratio));
    size_t nh = MAX((size_t)2, (size_t)llround((double)h * ratio));
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, nw, nh, 8, 0, rgb, (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst));
    CGColorSpaceRelease(rgb);
    if(ctx) {
      CGContextSetInterpolationQuality(ctx, kCGInterpolationMedium);
      CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)nw, (CGFloat)nh), image);
      scaled = CGBitmapContextCreateImage(ctx);
      CGContextRelease(ctx);
      if(scaled) { src = scaled; w = nw; h = nh; }
    }
  }
  NSMutableData *buf = [NSMutableData data];
  CGImageDestinationRef dest = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)buf, CFSTR("public.jpeg"), 1, NULL);
  if(dest) {
    NSDictionary *props = @{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality) };
    CGImageDestinationAddImage(dest, src, (__bridge CFDictionaryRef)props);
    if(!CGImageDestinationFinalize(dest)) buf = nil;
    CFRelease(dest);
  } else {
    buf = nil;
  }
  if(scaled) CGImageRelease(scaled);
  if(outW) *outW = w;
  if(outH) *outH = h;
  return buf;
}

static NSDictionary *cuContainerStatus(void) {
  cuContainerInit();
  NSMutableArray *parked = [NSMutableArray array];
  BOOL active = NO;
  CGDirectDisplayID did = 0;
  CGRect vb = CGRectZero;
  @synchronized(cuContainerLock) {
    cuContainerPruneDeadLocked(YES);
    active = cuContainerDisplay != nil && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID);
    did = active ? cuContainerDisplayID : 0;
    vb = active ? cuLiveDisplayBounds(did) : CGRectZero;
    if(active && !CGRectIsEmpty(vb)) cuContainerBounds = vb;
    for(NSDictionary *entry in cuParkedWindows.allValues) {
      [parked addObject:@{
        @"window_id": entry[@"window_id"] ?: @0,
        @"pid": entry[@"pid"] ?: @0,
        @"orig": entry[@"orig"] ?: @{},
        @"parked": entry[@"parked"] ?: @{},
        @"owner_count": @([entry[@"owners"] count]),
      }];
    }
  }
  return @{ @"ok": @YES, @"virtual_display_active": @(active), @"virtual_display_id": @(did),
            @"virtual_bounds": active ? cuRectDict(vb) : NSNull.null,
            @"parked_windows": parked, @"stream": cuResidentStreamStatus() };
}

static void cuContainerTeardownAll(void) {
  cuContainerInit();
  @synchronized(cuContainerLock) {
    cuDisplayKeepaliveGen++;
    cuDisplayKeepaliveUntil = 0;
  }
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    @synchronized(rs) {
      cuStreamGen++;
      rs.active = NO;
    }
  }
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  dispatch_async(cuStreamCtrlQ, ^{ @autoreleasepool {
    cuResidentStreamDetachOnCtrlQueue(0, NO);
    dispatch_semaphore_signal(sem);
  } });
  dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 400 * NSEC_PER_MSEC));
  @try { cuContainerUnpark(@{ @"force": @YES }); } @catch(NSException *e) {}
}
