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
static CGDirectDisplayID cuRetiredContainerDisplayID = 0;
static CGRect cuContainerBounds = { {0, 0}, {0, 0} };
static NSMutableDictionary<NSNumber *, NSMutableDictionary *> *cuParkedWindows = nil;
static NSObject *cuContainerLock = nil;
static dispatch_queue_t cuStreamCtrlQ = nil;
static uint64_t cuStreamGen = 0;
static uint32_t cuContainerSerialSeq = 0;

static void cuContainerInit(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    cuContainerLock = [NSObject new];
    cuParkedWindows = [NSMutableDictionary dictionary];
    cuStreamCtrlQ = dispatch_queue_create("net.codewhale.computer-use.stream-ctrl", DISPATCH_QUEUE_SERIAL);
  });
}

static BOOL cuIsContainerDisplayID(CGDirectDisplayID did) {
  if(!did) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    if(cuContainerDisplayID && did == cuContainerDisplayID) return YES;
    if(cuRetiredContainerDisplayID && did == cuRetiredContainerDisplayID) return YES;
  }
  return CGDisplayVendorNumber(did) == CU_CONTAINER_VENDOR_ID && CGDisplayModelNumber(did) == CU_CONTAINER_PRODUCT_ID;
}

static BOOL cuIsRetiredContainerDisplayID(CGDirectDisplayID did) {
  if(!did) return NO;
  cuContainerInit();
  @synchronized(cuContainerLock) {
    return cuRetiredContainerDisplayID != 0 && did == cuRetiredContainerDisplayID && cuContainerDisplayID == 0;
  }
}

static BOOL cuContainerContainsPoint(CGPoint p) {
  cuContainerInit();
  @synchronized(cuContainerLock) {
    return cuContainerDisplayID != 0 && CGRectContainsPoint(cuContainerBounds, p);
  }
}

static NSDictionary *cuRectDict(CGRect r) {
  return @{ @"x": @(r.origin.x), @"y": @(r.origin.y), @"w": @(r.size.width), @"h": @(r.size.height) };
}

static CGRect cuDictRect(NSDictionary *d) {
  if(![d isKindOfClass:NSDictionary.class]) return CGRectZero;
  return CGRectMake([d[@"x"] doubleValue], [d[@"y"] doubleValue], [d[@"w"] doubleValue], [d[@"h"] doubleValue]);
}

static void cuContainerDestroyDisplayLocked(void) {
  if(cuContainerDisplayID) cuRetiredContainerDisplayID = cuContainerDisplayID;
  cuContainerDisplay = nil;
  cuContainerDisplayID = 0;
  cuContainerBounds = CGRectZero;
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
    usleep(60000);
    cuFrame(winEl, &after);
  } @catch(NSException *e) {
    after = before;
  } @finally {
    if(wasEnhanced) AXUIElementSetAttributeValue(appEl, CFSTR("AXEnhancedUserInterface"), kCFBooleanTrue);
  }
  if(outPe) *outPe = pe;
  if(outSe) *outSe = se;
  return after;
}

static BOOL cuContainerEnsureDisplayLocked(NSString **why) {
  if(cuContainerDisplay && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID)) {
    cuContainerBounds = CGDisplayBounds(cuContainerDisplayID);
    return YES;
  }
  cuContainerDestroyDisplayLocked();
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
  double maxX = 0, maxY = 0;
  BOOL havePhysical = NO;
  for(uint32_t i = 0; i < count; i++) {
    if(active[i] == cuRetiredContainerDisplayID ||
       (CGDisplayVendorNumber(active[i]) == CU_CONTAINER_VENDOR_ID && CGDisplayModelNumber(active[i]) == CU_CONTAINER_PRODUCT_ID)) continue;
    CGRect b = CGDisplayBounds(active[i]);
    if(!havePhysical || CGRectGetMaxX(b) > maxX) maxX = CGRectGetMaxX(b);
    if(!havePhysical || CGRectGetMaxY(b) > maxY) maxY = CGRectGetMaxY(b);
    havePhysical = YES;
  }
  if(!havePhysical) {
    CGRect mb = CGDisplayBounds(CGMainDisplayID());
    maxX = CGRectGetMaxX(mb);
    maxY = CGRectGetMaxY(mb);
  }

  id created = nil;
  CGDirectDisplayID did = 0;
  for(int attempt = 0; attempt < 5 && !created; attempt++) {
    if(attempt > 0) usleep(200000);
    @autoreleasepool {
      uint32_t serial = (((uint32_t)getpid() & 0xFFFFu) << 16) | ((++cuContainerSerialSeq) & 0xFFFFu);
      if(serial == 0) serial = 1u;
      CUVirtualDisplayDescriptorProxy *desc = (CUVirtualDisplayDescriptorProxy *)[descCls new];
      desc.name = @"Codewhale Container";
      desc.maxPixelsWide = 2880;
      desc.maxPixelsHigh = 1800;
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
          if(cuContainerDisplay == d) cuContainerDestroyDisplayLocked();
        }
      };
      CUVirtualDisplayProxy *disp = [(CUVirtualDisplayProxy *)[dispCls alloc] initWithDescriptor:desc];
      if(!disp) continue;
      CUVirtualDisplayModeProxy *mode = [(CUVirtualDisplayModeProxy *)[modeCls alloc] initWithWidth:1440 height:900 refreshRate:60.0];
      CUVirtualDisplaySettingsProxy *settings = (CUVirtualDisplaySettingsProxy *)[setCls new];
      settings.hiDPI = 1;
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
  for(int i = 0; i < 20 && !CGDisplayIsActive(did); i++) usleep(50000);
  if(!CGDisplayIsActive(did)) {
    created = nil;
    if(why) *why = @"CGVirtualDisplay did not become active";
    return NO;
  }

  CGDisplayConfigRef cfg = NULL;
  if(CGBeginDisplayConfiguration(&cfg) == kCGErrorSuccess) {
    CGConfigureDisplayOrigin(cfg, did, (int32_t)llround(maxX), (int32_t)llround(maxY));
    CGCompleteDisplayConfiguration(cfg, kCGConfigureForSession);
    usleep(120000);
  }
  cuContainerDisplay = created;
  cuContainerDisplayID = did;
  cuRetiredContainerDisplayID = 0;
  cuContainerBounds = CGDisplayBounds(did);
  return YES;
}

static BOOL cuWindowIsFullscreen(AXUIElementRef win) {
  id fs = attr(win, @"AXFullScreen");
  return [fs isKindOfClass:NSNumber.class] && [fs boolValue];
}

static id cuFindAXWindow(AXUIElementRef appEl, pid_t pid, uint32_t wantWid, CGRect fallbackFrame, BOOL includeMinimized, uint32_t *outWid) {
  NSArray *wins = attr(appEl, @"AXWindows") ?: @[];
  id firstUsable = nil;
  uint32_t firstWid = 0;
  for(id w in wins) {
    AXUIElementRef ref = (__bridge AXUIElementRef)w;
    CGRect f = CGRectZero;
    BOOL hasFrame = cuFrame(ref, &f);
    id minVal = attr(ref, @"AXMinimized");
    BOOL isMin = [minVal isKindOfClass:NSNumber.class] && [minVal boolValue];
    if(isMin && !includeMinimized) continue;
    if(!isMin && (!hasFrame || f.size.width < 40 || f.size.height < 40)) continue;
    uint32_t wid = 0;
    pid_t owner = 0;
    cuElementWindow(w, pid, &wid, &owner, NULL);
    if(wantWid && wid == wantWid) {
      if(outWid) *outWid = wid;
      return w;
    }
    if(isMin) continue;
    if(!wantWid && !CGRectIsEmpty(fallbackFrame) &&
       fabs(f.origin.x - fallbackFrame.origin.x) < 4 && fabs(f.origin.y - fallbackFrame.origin.y) < 4 &&
       fabs(f.size.width - fallbackFrame.size.width) < 4 && fabs(f.size.height - fallbackFrame.size.height) < 4) {
      if(outWid) *outWid = wid;
      return w;
    }
    if(!firstUsable) { firstUsable = w; firstWid = wid; }
  }
  if(!wantWid && firstUsable) {
    if(outWid) *outWid = firstWid;
    return firstUsable;
  }
  return nil;
}

static NSDictionary *cuContainerPark(NSDictionary *req) {
  cuContainerInit();
  pid_t pid = [req[@"pid"] intValue];
  uint32_t wantWid = [req[@"window_id"] unsignedIntValue];
  BOOL useVirtual = req[@"virtual_display"] == nil ? YES : [req[@"virtual_display"] boolValue];
  NSString *ownerId = [req[@"owner_id"] isKindOfClass:NSString.class] && [req[@"owner_id"] length] ? req[@"owner_id"] : nil;
  if(pid <= 0) return @{ @"ok": @NO, @"error": @"bad_args: pid required" };
  NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if(!app || app.terminated) return @{ @"ok": @NO, @"error": @"app_not_found" };
  if([app.bundleIdentifier isEqual:@"net.codewhale.computer-use"]) return @{ @"ok": @NO, @"error": @"protected_application" };

  AXUIElementRef appEl = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(appEl, 1.5);
  @try {
    axPrepare(appEl);
    uint32_t wid = 0;
    id winObj = cuFindAXWindow(appEl, pid, wantWid, CGRectZero, NO, &wid);
    if(!winObj && wantWid && useVirtual) winObj = cuFindAXWindow(appEl, pid, 0, CGRectZero, NO, &wid);
    if(!winObj) {
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wantWid), @"mode": @"window", @"reason": @"no_window" };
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
      return @{ @"ok": @YES, @"parked": @NO, @"window_id": @0, @"mode": @"window", @"frame": cuRectDict(before), @"reason": @"window_id_unavailable" };
    }

    @synchronized(cuContainerLock) {
      if(cuParkedWindows[@(wid)] && cuContainerDisplay && CGDisplayIsActive(cuContainerDisplayID) &&
         CGRectIntersectsRect(before, cuContainerBounds)) {
        NSMutableDictionary *existing = cuParkedWindows[@(wid)];
        if(ownerId) {
          NSMutableSet *owners = existing[@"owners"];
          if(!owners) { owners = [NSMutableSet set]; existing[@"owners"] = owners; }
          [owners addObject:ownerId];
        }
        return @{ @"ok": @YES, @"parked": @YES, @"mode": @"virtual", @"window_id": @(wid),
                  @"virtual_display_id": @(cuContainerDisplayID), @"virtual_bounds": cuRectDict(cuContainerBounds),
                  @"orig_frame": existing[@"orig"], @"parked_frame": cuRectDict(before), @"already_parked": @YES };
      }
      NSString *why = nil;
      if(!cuContainerEnsureDisplayLocked(&why)) {
        return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(before), @"reason": why ?: @"virtual_display_unavailable" };
      }
      CGRect vb = cuContainerBounds;
      CGFloat margin = 40.0;
      CGFloat maxW = MAX(200.0, vb.size.width - margin * 2.0);
      CGFloat maxH = MAX(160.0, vb.size.height - margin * 2.0);
      CGFloat w = MIN(before.size.width, maxW);
      CGFloat h = MIN(before.size.height, maxH);
      NSUInteger offset = (cuParkedWindows.count % 4) * 28;
      CGFloat x = vb.origin.x + margin + offset;
      CGFloat y = vb.origin.y + margin + offset;
      if(x + w > CGRectGetMaxX(vb) - 16.0) x = MAX(vb.origin.x + 16.0, CGRectGetMaxX(vb) - w - 16.0);
      if(y + h > CGRectGetMaxY(vb) - 16.0) y = MAX(vb.origin.y + 16.0, CGRectGetMaxY(vb) - h - 16.0);
      CGRect dest = CGRectMake(floor(x), floor(y), floor(w), floor(h));
      AXError pe = kAXErrorFailure, se = kAXErrorFailure;
      CGRect after = cuContainerApplyFrameSafe(appEl, winEl, dest, before, NO, &pe, &se);
      if(!CGRectIntersectsRect(after, vb) && CGDisplayIsActive(cuContainerDisplayID)) {
        usleep(120000);
        vb = CGDisplayBounds(cuContainerDisplayID);
        cuContainerBounds = vb;
        x = vb.origin.x + margin + offset;
        y = vb.origin.y + margin + offset;
        if(x + w > CGRectGetMaxX(vb) - 16.0) x = MAX(vb.origin.x + 16.0, CGRectGetMaxX(vb) - w - 16.0);
        if(y + h > CGRectGetMaxY(vb) - 16.0) y = MAX(vb.origin.y + 16.0, CGRectGetMaxY(vb) - h - 16.0);
        dest = CGRectMake(floor(x), floor(y), floor(w), floor(h));
        after = cuContainerApplyFrameSafe(appEl, winEl, dest, before, NO, &pe, &se);
      }
      if(!CGRectIntersectsRect(after, vb)) {
        if(cuParkedWindows.count == 0) cuContainerDestroyDisplayLocked();
        return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wid), @"mode": @"window", @"frame": cuRectDict(after), @"reason": @"window_refused_move" };
      }
      NSMutableSet *owners = ownerId ? [NSMutableSet setWithObject:ownerId] : [NSMutableSet set];
      cuParkedWindows[@(wid)] = [@{ @"window_id": @(wid), @"pid": @(pid), @"orig": cuRectDict(before), @"parked": cuRectDict(after), @"owners": owners } mutableCopy];
      return @{ @"ok": @YES, @"parked": @YES, @"mode": @"virtual", @"window_id": @(wid),
                @"virtual_display_id": @(cuContainerDisplayID), @"virtual_bounds": cuRectDict(vb),
                @"orig_frame": cuRectDict(before), @"parked_frame": cuRectDict(after) };
    }
  } @catch(NSException *e) {
    @synchronized(cuContainerLock) {
      if(cuParkedWindows.count == 0) cuContainerDestroyDisplayLocked();
    }
    return @{ @"ok": @YES, @"parked": @NO, @"window_id": @(wantWid), @"mode": @"window", @"reason": e.reason ?: @"park_exception" };
  } @finally {
    CFRelease(appEl);
  }
}

static NSDictionary *cuContainerUnpark(NSDictionary *req) {
  cuContainerInit();
  pid_t filterPid = [req[@"pid"] intValue];
  uint32_t filterWid = [req[@"window_id"] unsignedIntValue];
  BOOL keepDisplay = [req[@"keep_display"] boolValue];
  NSString *ownerId = [req[@"owner_id"] isKindOfClass:NSString.class] && [req[@"owner_id"] length] ? req[@"owner_id"] : nil;
  BOOL force = [req[@"force"] boolValue] || (filterPid <= 0 && filterWid == 0);
  NSMutableArray *restored = [NSMutableArray array];
  BOOL vdispActive = NO;
  @synchronized(cuContainerLock) {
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
        [owners removeObject:ownerId];
        if(owners.count > 0) continue;
      }
      CGRect orig = cuDictRect(entry[@"orig"]);
      CGRect parked = cuDictRect(entry[@"parked"]);
      BOOL moved = NO;
      BOOL keepRecord = NO;
      NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      if(app && !app.terminated) {
        AXUIElementRef appEl = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(appEl, 1.0);
        @try {
          axPrepare(appEl);
          uint32_t resolvedWid = 0;
          id winObj = cuFindAXWindow(appEl, pid, wid, parked, YES, &resolvedWid);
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
              cuContainerApplyFrameSafe(appEl, winEl, orig, current, YES, &pe, &se);
              moved = (pe == kAXErrorSuccess);
            }
            if(wasMin && !moved && !force) keepRecord = YES;
          }
        } @catch(NSException *e) {
          moved = NO;
        } @finally {
          CFRelease(appEl);
        }
      }
      [restored addObject:@{ @"window_id": @(wid), @"pid": @(pid), @"restored": @(moved), @"orig_frame": entry[@"orig"] }];
      if(!keepRecord) [cuParkedWindows removeObjectForKey:key];
    }
    if(cuParkedWindows.count == 0 && !keepDisplay) cuContainerDestroyDisplayLocked();
    vdispActive = (cuContainerDisplay != nil && cuContainerDisplayID != 0 && CGDisplayIsActive(cuContainerDisplayID));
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
  if(![statusNum isKindOfClass:NSNumber.class] || [statusNum integerValue] != SCFrameStatusComplete) return;
  if(!CMSampleBufferGetImageBuffer(sampleBuffer)) return;
  @synchronized(self) {
    if(self.stream != stream) return;
    CFRetain(sampleBuffer);
    if(self.latestSample) CFRelease(self.latestSample);
    self.latestSample = sampleBuffer;
    self.lastFrameAt = NSProcessInfo.processInfo.systemUptime;
  }
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  pid_t targetPid = 0;
  uint32_t targetWid = 0;
  BOOL unexpected = NO;
  @synchronized(self) {
    if(self.stream != stream) return;
    unexpected = YES;
    self.active = NO;
    targetPid = self.pid;
    targetWid = self.windowID;
    self.windowID = 0;
    self.pid = 0;
    self.revoked = YES;
    self.revokeReason = error.localizedDescription ?: @"Screen sharing stopped by user";
    self.stream = nil;
    [self clearSampleLocked];
  }
  if(unexpected && (targetPid > 0 || targetWid > 0)) {
    NSMutableDictionary *unparkReq = [NSMutableDictionary dictionary];
    unparkReq[@"force"] = @YES;
    if(targetPid > 0) unparkReq[@"pid"] = @(targetPid);
    if(targetWid > 0) unparkReq[@"window_id"] = @(targetWid);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
      cuContainerUnpark(unparkReq);
    } });
  }
}
- (CGImageRef)copyLatestImageForWindow:(uint32_t)wid maxAge:(double)maxAge {
  if(!cuResolveCoreVideo()) return NULL;
  CMSampleBufferRef sample = NULL;
  @synchronized(self) {
    if(!self.active || self.windowID != wid || !self.latestSample) return NULL;
    if(NSProcessInfo.processInfo.systemUptime - self.lastFrameAt > maxAge) return NULL;
    sample = (CMSampleBufferRef)CFRetain(self.latestSample);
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
  return img;
}
@end

static id cuResidentStreamObj = nil;

static id cuGetResidentStream(void) {
  if(@available(macOS 14.0, *)) {
    cuContainerInit();
    @synchronized(cuContainerLock) {
      if(!cuResidentStreamObj) cuResidentStreamObj = [CUResidentStream new];
      return cuResidentStreamObj;
    }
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

static CGImageRef cuResidentStreamCopyFrame(uint32_t wid) {
  if(@available(macOS 14.0, *)) {
    CUResidentStream *rs = cuGetResidentStream();
    return [rs copyLatestImageForWindow:wid maxAge:2.0];
  }
  return NULL;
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
      CGFloat scale = filter.pointPixelScale > 0 ? filter.pointPixelScale : 2.0;
      CGRect rect = filter.contentRect;
      if(rect.size.width < 1 || rect.size.height < 1) rect = target.frame;
      cfg.width = (size_t)MAX(2, llround(rect.size.width * scale));
      cfg.height = (size_t)MAX(2, llround(rect.size.height * scale));
      cfg.pixelFormat = 'BGRA';
      cfg.minimumFrameInterval = CMTimeMake(1, 15);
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
    active = cuContainerDisplay != nil && cuContainerDisplayID && CGDisplayIsActive(cuContainerDisplayID);
    did = active ? cuContainerDisplayID : 0;
    vb = active ? CGDisplayBounds(did) : CGRectZero;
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
  dispatch_sync(cuStreamCtrlQ, ^{ @autoreleasepool {
    cuResidentStreamDetachOnCtrlQueue(0, NO);
  } });
  @try { cuContainerUnpark(@{}); } @catch(NSException *e) {}
}
