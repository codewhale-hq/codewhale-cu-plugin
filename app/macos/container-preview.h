#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreVideo/CoreVideo.h>
#import <QuartzCore/QuartzCore.h>
#include <math.h>

@interface CUContainerActionButton : NSButton
@end
@implementation CUContainerActionButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface CUContainerWindow : NSPanel
@end
@implementation CUContainerWindow
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface CUContainerVideoView : NSView
@property(retain) CALayer *videoLayer;
@property(retain) CALayer *overlayLayer;
@property(retain) CAShapeLayer *cursorDot;
@property(retain) NSTextField *placeholder;
@property(assign) CGSize frameSize;
@property(assign) CGFloat normX;
@property(assign) CGFloat normY;
@property(assign) BOOL hasCursor;
@property(retain) NSTimer *cursorFade;
- (void)presentSurface:(IOSurfaceRef)surface size:(CGSize)size;
- (void)clearVideo;
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click;
- (void)hideCursor;
@end

@implementation CUContainerVideoView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if(self) {
    self.wantsLayer = YES;
    self.layer.backgroundColor = [NSColor colorWithSRGBRed:0.045 green:0.060 blue:0.095 alpha:1.0].CGColor;
    self.videoLayer = [CALayer layer];
    self.videoLayer.contentsGravity = kCAGravityResizeAspect;
    self.videoLayer.masksToBounds = YES;
    [self.layer addSublayer:self.videoLayer];
    self.overlayLayer = [CALayer layer];
    self.overlayLayer.masksToBounds = YES;
    [self.layer addSublayer:self.overlayLayer];
    self.cursorDot = [CAShapeLayer layer];
    self.cursorDot.bounds = CGRectMake(0, 0, 12, 12);
    CGPathRef circle = CGPathCreateWithEllipseInRect(self.cursorDot.bounds, NULL);
    self.cursorDot.path = circle;
    CGPathRelease(circle);
    self.cursorDot.fillColor = [NSColor colorWithSRGBRed:0x69/255.0 green:0xDA/255.0 blue:0xE4/255.0 alpha:0.95].CGColor;
    self.cursorDot.strokeColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.95].CGColor;
    self.cursorDot.lineWidth = 2.0;
    self.cursorDot.opacity = 0;
    [self.overlayLayer addSublayer:self.cursorDot];
    self.placeholder = [NSTextField labelWithString:@"Starting live container view…"];
    self.placeholder.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    self.placeholder.textColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.55];
    self.placeholder.alignment = NSTextAlignmentCenter;
    self.placeholder.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin | NSViewMaxYMargin;
    self.placeholder.frame = NSMakeRect(16, (NSHeight(frame) - 20) / 2, MAX(40, NSWidth(frame) - 32), 20);
    [self addSubview:self.placeholder];
    self.normX = -1;
    self.normY = -1;
  }
  return self;
}
- (void)layout {
  [super layout];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.videoLayer.frame = self.bounds;
  self.overlayLayer.frame = self.bounds;
  [CATransaction commit];
  if(self.hasCursor) [self positionCursorAnimated:NO click:NO];
}
- (CGRect)renderedContentRect {
  CGRect bounds = self.bounds;
  if(self.frameSize.width < 1 || self.frameSize.height < 1 || bounds.size.width < 1 || bounds.size.height < 1) return bounds;
  CGFloat scale = MIN(bounds.size.width / self.frameSize.width, bounds.size.height / self.frameSize.height);
  CGFloat w = self.frameSize.width * scale;
  CGFloat h = self.frameSize.height * scale;
  return CGRectMake((bounds.size.width - w) / 2.0, (bounds.size.height - h) / 2.0, w, h);
}
- (void)presentSurface:(IOSurfaceRef)surface size:(CGSize)size {
  if(!surface) return;
  self.frameSize = size;
  self.placeholder.hidden = YES;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.videoLayer.contents = (id)surface;
  [CATransaction commit];
  if(self.hasCursor) [self positionCursorAnimated:NO click:NO];
}
- (void)clearVideo {
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.videoLayer.contents = nil;
  [CATransaction commit];
  self.frameSize = CGSizeZero;
  self.placeholder.hidden = NO;
  [self hideCursor];
}
- (void)positionCursorAnimated:(BOOL)animated click:(BOOL)click {
  if(self.normX < 0 || self.normX > 1 || self.normY < 0 || self.normY > 1) return;
  CGRect r = [self renderedContentRect];
  CGPoint pt = CGPointMake(r.origin.x + self.normX * r.size.width, r.origin.y + (1.0 - self.normY) * r.size.height);
  [CATransaction begin];
  [CATransaction setDisableActions:!animated];
  [CATransaction setAnimationDuration:animated ? 0.14 : 0.0];
  self.cursorDot.position = pt;
  self.cursorDot.opacity = 1.0;
  [CATransaction commit];
  if(click) {
    CAShapeLayer *ring = [CAShapeLayer layer];
    ring.bounds = CGRectMake(0, 0, 26, 26);
    ring.position = pt;
    CGPathRef p = CGPathCreateWithEllipseInRect(ring.bounds, NULL);
    ring.path = p;
    CGPathRelease(p);
    ring.fillColor = [NSColor colorWithSRGBRed:0x69/255.0 green:0xDA/255.0 blue:0xE4/255.0 alpha:0.25].CGColor;
    ring.strokeColor = [NSColor colorWithSRGBRed:0x69/255.0 green:0xDA/255.0 blue:0xE4/255.0 alpha:0.95].CGColor;
    ring.lineWidth = 1.8;
    ring.opacity = 0;
    [self.overlayLayer insertSublayer:ring below:self.cursorDot];
    CABasicAnimation *sc = [CABasicAnimation animationWithKeyPath:@"transform.scale"];
    sc.fromValue = @0.35; sc.toValue = @1.35;
    CABasicAnimation *op = [CABasicAnimation animationWithKeyPath:@"opacity"];
    op.fromValue = @0.9; op.toValue = @0.0;
    CAAnimationGroup *grp = [CAAnimationGroup animation];
    grp.animations = @[sc, op];
    grp.duration = 0.38;
    [CATransaction begin];
    [CATransaction setCompletionBlock:^{ [ring removeFromSuperlayer]; }];
    [ring addAnimation:grp forKey:@"pulse"];
    [CATransaction commit];
  }
}
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click {
  BOOL wasVisible = self.hasCursor;
  self.normX = nx;
  self.normY = ny;
  self.hasCursor = YES;
  [self positionCursorAnimated:wasVisible click:click];
  [self.cursorFade invalidate];
  self.cursorFade = [NSTimer scheduledTimerWithTimeInterval:6.0 target:self selector:@selector(hideCursorTimer:) userInfo:nil repeats:NO];
}
- (void)hideCursorTimer:(NSTimer *)timer {
  self.cursorFade = nil;
  [self hideCursor];
}
- (void)hideCursor {
  [self.cursorFade invalidate];
  self.cursorFade = nil;
  self.hasCursor = NO;
  self.cursorDot.opacity = 0;
}
- (void)dealloc {
  [self.cursorFade invalidate];
  [_cursorFade release];
  [_videoLayer release];
  [_overlayLayer release];
  [_cursorDot release];
  [_placeholder release];
  [super dealloc];
}
@end

API_AVAILABLE(macos(14.0))
@interface CUContainerPreviewController : NSObject <SCStreamOutput, SCStreamDelegate, NSWindowDelegate>
@property(retain) CUContainerWindow *panel;
@property(retain) NSView *headerBar;
@property(retain) NSView *statusDot;
@property(retain) NSTextField *titleLabel;
@property(retain) CUContainerActionButton *returnButton;
@property(retain) CUContainerActionButton *pauseButton;
@property(retain) CUContainerActionButton *stopButton;
@property(retain) CUContainerActionButton *hideButton;
@property(retain) CUContainerVideoView *videoView;
@property(retain) SCStream *stream;
@property(retain) SCStreamConfiguration *streamConfig;
@property(assign) dispatch_queue_t sampleQueue;
@property(retain) NSDictionary *state;
@property(retain) NSDictionary *session;
@property(copy) NSString *dismissedSessionId;
@property(retain) NSMutableSet *revokedSessionIds;
@property(copy) void (^onStateChange)(void);
@property(assign) uint32_t streamingWindowId;
@property(assign) CGDirectDisplayID streamingDisplayId;
@property(assign) pid_t streamingPid;
@property(assign) pid_t attachingPid;
@property(assign) uint32_t attachingWindowId;
@property(assign) CGDirectDisplayID attachingDisplayId;
@property(assign) CGRect streamFrame;
@property(assign) BOOL streaming;
@property(assign) BOOL attaching;
@property(assign) BOOL userHidden;
@property(assign) BOOL panelVisibleFlag;
@property(assign) BOOL frameDispatchPending;
@property(assign) uint64_t attachGeneration;
@property(assign) NSUInteger retryCount;
@property(assign) NSTimeInterval lastRearmCheck;
@property(retain) NSTimer *retryTimer;
- (BOOL)updateWithState:(NSDictionary *)state;
- (void)updateAgentCursor:(NSDictionary *)data;
- (void)showContainer;
- (void)hideContainer;
- (BOOL)isActiveSession;
- (BOOL)isHandlingSession;
- (BOOL)isPanelVisible;
- (void)invalidate;
@end

@implementation CUContainerPreviewController
- (instancetype)init {
  self = [super init];
  if(self) {
    _sampleQueue = dispatch_queue_create("net.codewhale.computer-use.container-preview", DISPATCH_QUEUE_SERIAL);
    _userHidden = YES;
    _revokedSessionIds = [[NSMutableSet alloc] init];
  }
  return self;
}
- (BOOL)isActiveSession { return self.session != nil; }
- (BOOL)isPanelVisible { return self.panel != nil && self.panel.isVisible; }
- (BOOL)isHandlingSession {
  if(!self.session || !CGPreflightScreenCaptureAccess()) return NO;
  NSDictionary *target = [self.session[@"target"] isKindOfClass:NSDictionary.class] ? self.session[@"target"] : nil;
  pid_t pid = cuNumberInt(target[@"pid"]);
  if(pid <= 0) return NO;
  NSRunningApplication *running = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if(!running || running.terminated) return NO;
  return self.streaming || self.attaching || self.retryTimer != nil;
}
- (CGDirectDisplayID)currentVirtualDisplayId {
  NSDictionary *target = [self.session[@"target"] isKindOfClass:NSDictionary.class] ? self.session[@"target"] : nil;
  return cuNumberUInt32(target[@"virtualDisplayId"]);
}
- (void)notifyStateChange {
  if(self.onStateChange) self.onStateChange();
}
- (void)setPanelVisibleAtomic:(BOOL)visible {
  @synchronized(self) {
    self.panelVisibleFlag = visible;
  }
}
- (void)ensurePanelOnPhysicalScreen {
  if(!self.panel) return;
  CGDirectDisplayID vdid = [self currentVirtualDisplayId];
  NSScreen *cur = self.panel.screen;
  NSScreen *target = (cur && !cuIsVirtualDisplayID(cuScreenDisplayID(cur), vdid)) ? cur : cuPhysicalScreen(nil, vdid);
  if(!target) return;
  NSRect visible = target.visibleFrame;
  NSRect frame = self.panel.frame;
  CGFloat w = MIN(NSWidth(frame), MAX(300, NSWidth(visible) - 32));
  CGFloat h = MIN(NSHeight(frame), MAX(210, NSHeight(visible) - 32));
  CGFloat x = MAX(NSMinX(visible) + 8, MIN(NSMinX(frame), NSMaxX(visible) - w - 8));
  CGFloat y = MAX(NSMinY(visible) + 8, MIN(NSMinY(frame), NSMaxY(visible) - h - 8));
  NSRect clamped = NSMakeRect(x, y, w, h);
  if(!NSEqualRects(clamped, frame)) [self.panel setFrame:clamped display:NO];
}
- (void)computeStreamSizeForSrcRect:(CGRect)srcRect visible:(BOOL)visible outWidth:(size_t *)outW outHeight:(size_t *)outH {
  double sw = srcRect.size.width >= 1 ? srcRect.size.width : 1280.0;
  double sh = srcRect.size.height >= 1 ? srcRect.size.height : 800.0;
  if(!visible) {
    double down = 160.0 / MAX(sw, sh);
    *outW = (size_t)MAX(64, llround(sw * down));
    *outH = (size_t)MAX(64, llround(sh * down));
    return;
  }
  CGFloat backing = (self.panel && self.panel.backingScaleFactor > 0) ? self.panel.backingScaleFactor : 2.0;
  CGSize viewSize = (self.videoView && self.videoView.bounds.size.width >= 1 && self.videoView.bounds.size.height >= 1)
    ? self.videoView.bounds.size
    : CGSizeMake(460.0, 276.0);
  double fit = MIN((double)viewSize.width / sw, (double)viewSize.height / sh) * (double)backing;
  size_t tw = (size_t)MAX(2, llround(sw * fit));
  size_t th = (size_t)MAX(2, llround(sh * fit));
  if(tw > 1280 || th > 1280) {
    double down = 1280.0 / (double)MAX(tw, th);
    tw = (size_t)MAX(2, llround((double)tw * down));
    th = (size_t)MAX(2, llround((double)th * down));
  }
  *outW = tw;
  *outH = th;
}
- (void)syncStreamConfiguration {
  if(!self.stream || !self.streamConfig) return;
  BOOL visible = self.panel != nil && self.panel.isVisible;
  CMTime wanted = visible ? CMTimeMake(1, 12) : CMTimeMake(2, 1);
  NSInteger wantedDepth = visible ? 2 : 1;
  size_t targetW = self.streamConfig.width, targetH = self.streamConfig.height;
  [self computeStreamSizeForSrcRect:self.streamFrame visible:visible outWidth:&targetW outHeight:&targetH];
  CMTime current = self.streamConfig.minimumFrameInterval;
  if(current.value == wanted.value && current.timescale == wanted.timescale &&
     self.streamConfig.width == targetW && self.streamConfig.height == targetH &&
     self.streamConfig.queueDepth == wantedDepth) return;
  self.streamConfig.minimumFrameInterval = wanted;
  self.streamConfig.width = targetW;
  self.streamConfig.height = targetH;
  self.streamConfig.queueDepth = wantedDepth;
  [self.stream updateConfiguration:self.streamConfig completionHandler:^(NSError *error) { (void)error; }];
}
- (void)windowDidEndLiveResize:(NSNotification *)notification {
  if(!self.stream || !self.streamConfig || !self.panel || !self.panel.isVisible) return;
  if(self.streamFrame.size.width < 1 || self.streamFrame.size.height < 1) return;
  [self syncStreamConfiguration];
}
- (CUContainerActionButton *)headerButtonWithSymbol:(NSString *)symbol tip:(NSString *)tip tint:(NSColor *)tint action:(SEL)action {
  CUContainerActionButton *btn = [[[CUContainerActionButton alloc] initWithFrame:NSMakeRect(0, 0, 26, 24)] autorelease];
  btn.bordered = NO;
  btn.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:tip];
  btn.contentTintColor = tint ?: [NSColor colorWithCalibratedWhite:0.92 alpha:0.9];
  btn.toolTip = tip;
  btn.accessibilityLabel = tip;
  btn.target = self;
  btn.action = action;
  btn.wantsLayer = YES;
  btn.layer.cornerRadius = 6;
  btn.layer.backgroundColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.08].CGColor;
  return btn;
}
- (void)buildPanel {
  NSScreen *screen = cuPhysicalScreen(nil, [self currentVirtualDisplayId]);
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1280, 800);
  CGFloat w = MIN(460, MAX(320, NSWidth(visible) - 32));
  CGFloat h = MIN(312, MAX(220, NSHeight(visible) - 32));
  NSRect frame = NSMakeRect(NSMaxX(visible) - w - 16, NSMinY(visible) + 16, w, h);
  self.panel = [[[CUContainerWindow alloc] initWithContentRect:frame
                                                     styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel | NSWindowStyleMaskResizable
                                                       backing:NSBackingStoreBuffered
                                                         defer:NO] autorelease];
  self.panel.title = @"Codewhale Container";
  self.panel.delegate = self;
  self.panel.opaque = NO;
  self.panel.backgroundColor = NSColor.clearColor;
  self.panel.hasShadow = YES;
  self.panel.hidesOnDeactivate = NO;
  self.panel.movableByWindowBackground = YES;
  self.panel.level = NSFloatingWindowLevel;
  self.panel.sharingType = NSWindowSharingNone;
  self.panel.minSize = NSMakeSize(300, 210);
  self.panel.maxSize = NSMakeSize(960, 680);
  self.panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
  self.panel.animationBehavior = NSWindowAnimationBehaviorNone;
  self.panel.releasedWhenClosed = NO;

  NSView *root = [[[NSView alloc] initWithFrame:NSMakeRect(0, 0, w, h)] autorelease];
  root.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  root.wantsLayer = YES;
  root.layer.cornerRadius = 14;
  root.layer.masksToBounds = YES;
  root.layer.backgroundColor = [NSColor colorWithSRGBRed:0.055 green:0.075 blue:0.115 alpha:0.96].CGColor;
  root.layer.borderWidth = 1.5;
  root.layer.borderColor = [NSColor.systemPurpleColor colorWithAlphaComponent:0.82].CGColor;
  self.panel.contentView = root;

  CGFloat barH = 36;
  self.headerBar = [[[NSView alloc] initWithFrame:NSMakeRect(0, h - barH, w, barH)] autorelease];
  self.headerBar.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
  self.headerBar.wantsLayer = YES;
  self.headerBar.layer.backgroundColor = [NSColor colorWithSRGBRed:0.09 green:0.11 blue:0.17 alpha:0.95].CGColor;
  [root addSubview:self.headerBar];

  self.statusDot = [[[NSView alloc] initWithFrame:NSMakeRect(12, 14, 8, 8)] autorelease];
  self.statusDot.wantsLayer = YES;
  self.statusDot.layer.cornerRadius = 4;
  self.statusDot.layer.backgroundColor = NSColor.systemPurpleColor.CGColor;
  [self.headerBar addSubview:self.statusDot];

  self.titleLabel = [NSTextField labelWithString:@"Codewhale Container"];
  self.titleLabel.font = [NSFont systemFontOfSize:12 weight:NSFontWeightSemibold];
  self.titleLabel.textColor = [NSColor colorWithCalibratedWhite:0.96 alpha:1.0];
  self.titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  self.titleLabel.frame = NSMakeRect(26, 9, MAX(80, w - 160), 18);
  self.titleLabel.autoresizingMask = NSViewWidthSizable;
  [self.headerBar addSubview:self.titleLabel];

  self.hideButton = [self headerButtonWithSymbol:@"xmark" tip:@"Hide container preview" tint:[NSColor colorWithCalibratedWhite:0.82 alpha:0.9] action:@selector(hidePressed:)];
  self.hideButton.frame = NSMakeRect(w - 34, 6, 26, 24);
  self.hideButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.hideButton];

  self.stopButton = [self headerButtonWithSymbol:@"stop.fill" tip:@"Stop computer use" tint:[NSColor systemRedColor] action:@selector(stopPressed:)];
  self.stopButton.frame = NSMakeRect(w - 64, 6, 26, 24);
  self.stopButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.stopButton];

  self.pauseButton = [self headerButtonWithSymbol:@"pause.fill" tip:@"Pause computer use" tint:[NSColor colorWithCalibratedWhite:0.92 alpha:0.95] action:@selector(pausePressed:)];
  self.pauseButton.frame = NSMakeRect(w - 94, 6, 26, 24);
  self.pauseButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.pauseButton];

  self.returnButton = [self headerButtonWithSymbol:@"macwindow.on.rectangle" tip:@"Return window to main screen" tint:[NSColor colorWithSRGBRed:0x69/255.0 green:0xDA/255.0 blue:0xE4/255.0 alpha:1.0] action:@selector(returnWindowPressed:)];
  self.returnButton.frame = NSMakeRect(w - 124, 6, 26, 24);
  self.returnButton.autoresizingMask = NSViewMinXMargin;
  self.returnButton.hidden = YES;
  [self.headerBar addSubview:self.returnButton];

  self.videoView = [[[CUContainerVideoView alloc] initWithFrame:NSMakeRect(0, 0, w, h - barH)] autorelease];
  self.videoView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [root addSubview:self.videoView];
}
- (void)stopStream {
  [self.retryTimer invalidate];
  self.retryTimer = nil;
  self.attachGeneration++;
  self.streaming = NO;
  self.attaching = NO;
  self.streamingWindowId = 0;
  self.streamingDisplayId = 0;
  self.streamingPid = 0;
  self.attachingPid = 0;
  self.attachingWindowId = 0;
  self.attachingDisplayId = 0;
  self.streamFrame = CGRectZero;
  self.streamConfig = nil;
  SCStream *old = [self.stream retain];
  self.stream = nil;
  if(old) {
    [old removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
    [old stopCaptureWithCompletionHandler:^(NSError *error) {
      [old release];
    }];
  }
  [self.videoView clearVideo];
}
- (void)scheduleRetryForSession {
  if(self.retryCount >= 6 || !self.session) {
    self.videoView.placeholder.stringValue = @"Waiting for app window…";
    [self notifyStateChange];
    return;
  }
  static const NSTimeInterval kRetryDelays[6] = { 0.5, 0.75, 1.0, 1.5, 2.0, 2.5 };
  NSTimeInterval delay = kRetryDelays[MIN(self.retryCount, (NSUInteger)5)];
  self.retryCount++;
  [self.retryTimer invalidate];
  self.retryTimer = [NSTimer scheduledTimerWithTimeInterval:delay target:self selector:@selector(retryTick:) userInfo:nil repeats:NO];
  [self notifyStateChange];
}
- (void)retryTick:(NSTimer *)timer {
  self.retryTimer = nil;
  if(self.session) [self attachStreamForSession:self.session];
  else [self notifyStateChange];
}
- (BOOL)isSharingIndicatorSCWindow:(SCWindow *)w {
  if(!w || w.windowLayer != 0) return YES;
  if(w.frame.size.width < 40 || w.frame.size.height < 40) return YES;
  if(w.frame.size.width <= 120 && w.frame.size.height <= 40 && [w.title isEqualToString:@"Window"]) return YES;
  return NO;
}
- (BOOL)targetMatchesActiveOrPendingPid:(pid_t)pid windowId:(uint32_t)wantWid displayId:(CGDirectDisplayID)wantDisp {
  if(self.attaching && self.attachingPid == pid && self.attachingWindowId == wantWid && self.attachingDisplayId == wantDisp) return YES;
  if(!self.streaming || self.streamingPid != pid) return NO;
  if(wantWid > 0 && self.streamingWindowId == wantWid) return YES;
  if(wantWid == 0 && self.streamingWindowId > 0) return YES;
  if(self.streamingWindowId == 0 && self.streamingDisplayId > 0 && wantDisp > 0 && self.streamingDisplayId == wantDisp) return YES;
  return NO;
}
- (BOOL)windowExistsForId:(uint32_t)wid {
  if(!wid) return NO;
  NSArray *list = (NSArray *)CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid);
  BOOL found = NO;
  for(NSDictionary *info in list) {
    if(cuNumberUInt32(info[(id)kCGWindowNumber]) == wid) {
      found = YES;
      break;
    }
  }
  if(list) CFRelease((CFArrayRef)list);
  return found;
}
- (BOOL)pidHasLiveWindow:(pid_t)pid {
  if(pid <= 0) return NO;
  NSArray *list = (NSArray *)CGWindowListCopyWindowInfo(kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  BOOL found = NO;
  for(NSDictionary *info in list) {
    if(cuNumberInt(info[(id)kCGWindowOwnerPID]) != pid || cuNumberInt(info[(id)kCGWindowLayer]) != 0) continue;
    if(cuIsSharingIndicatorCGWindow(info)) continue;
    CGRect b = CGRectZero;
    if(CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)info[(id)kCGWindowBounds], &b) && b.size.width >= 40 && b.size.height >= 40) {
      found = YES;
      break;
    }
  }
  if(list) CFRelease((CFArrayRef)list);
  return found;
}
- (CGRect)liveWindowBoundsForId:(uint32_t)wid {
  if(!wid) return CGRectZero;
  NSArray *list = (NSArray *)CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid);
  CGRect out = CGRectZero;
  for(NSDictionary *info in list) {
    if(cuNumberUInt32(info[(id)kCGWindowNumber]) == wid) {
      CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)info[(id)kCGWindowBounds], &out);
      break;
    }
  }
  if(list) CFRelease((CFArrayRef)list);
  return out;
}
- (void)attachStreamForSession:(NSDictionary *)session {
  if(!CGPreflightScreenCaptureAccess()) return;
  NSDictionary *target = [session[@"target"] isKindOfClass:NSDictionary.class] ? session[@"target"] : nil;
  pid_t pid = cuNumberInt(target[@"pid"]);
  uint32_t wantWid = cuNumberUInt32(target[@"windowId"]);
  CGDirectDisplayID wantDisp = cuNumberUInt32(target[@"virtualDisplayId"]);
  if(pid <= 0) return;
  if([self targetMatchesActiveOrPendingPid:pid windowId:wantWid displayId:wantDisp]) return;
  [self stopStream];
  self.attaching = YES;
  self.attachingPid = pid;
  self.attachingWindowId = wantWid;
  self.attachingDisplayId = wantDisp;
  self.videoView.placeholder.stringValue = @"Starting live container view…";
  BOOL startVisible = !self.userHidden && self.panel != nil && self.panel.isVisible;
  uint64_t gen = ++self.attachGeneration;
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:NO completionHandler:^(SCShareableContent *content, NSError *error) {
    @autoreleasepool {
      if(error || !content) {
        dispatch_async(dispatch_get_main_queue(), ^{
          if(self.attachGeneration == gen) {
            self.attaching = NO;
            [self scheduleRetryForSession];
          }
        });
        return;
      }
      SCWindow *match = nil;
      if(wantWid > 0) {
        for(SCWindow *w in content.windows) {
          if(w.windowID == wantWid && ![self isSharingIndicatorSCWindow:w]) { match = w; break; }
        }
      }
      if(!match) {
        CGRect dispBounds = (wantDisp > 0 && CGDisplayIsActive(wantDisp)) ? CGDisplayBounds(wantDisp) : CGRectZero;
        SCWindow *bestOnDisp = nil;
        double bestOnDispArea = -1;
        SCWindow *bestAny = nil;
        double bestAnyArea = -1;
        for(SCWindow *w in content.windows) {
          if(w.owningApplication.processID != pid || [self isSharingIndicatorSCWindow:w]) continue;
          double area = (double)w.frame.size.width * (double)w.frame.size.height;
          if(!CGRectIsEmpty(dispBounds)) {
            CGPoint center = CGPointMake(CGRectGetMidX(w.frame), CGRectGetMidY(w.frame));
            if(CGRectContainsPoint(dispBounds, center) && area > bestOnDispArea) {
              bestOnDisp = w;
              bestOnDispArea = area;
            }
          }
          if(area > bestAnyArea) {
            bestAny = w;
            bestAnyArea = area;
          }
        }
        match = bestOnDisp ?: bestAny;
      }
      SCDisplay *dispMatch = nil;
      if(!match && wantDisp > 0) {
        for(SCDisplay *d in content.displays) {
          if(d.displayID == wantDisp) { dispMatch = d; break; }
        }
      }
      if(!match && !dispMatch) {
        dispatch_async(dispatch_get_main_queue(), ^{
          if(self.attachGeneration == gen) {
            self.attaching = NO;
            [self scheduleRetryForSession];
          }
        });
        return;
      }
      SCContentFilter *filter = match
        ? [[[SCContentFilter alloc] initWithDesktopIndependentWindow:match] autorelease]
        : [[[SCContentFilter alloc] initWithDisplay:dispMatch excludingWindows:@[]] autorelease];
      SCStreamConfiguration *cfg = [[SCStreamConfiguration new] autorelease];
      CGRect srcRect = match ? (filter.contentRect.size.width > 1 ? filter.contentRect : match.frame) : CGDisplayBounds(dispMatch.displayID);
      size_t pw = 160, ph = 100;
      if(startVisible) {
        CGFloat scale = filter.pointPixelScale > 0 ? filter.pointPixelScale : 1.0;
        pw = (size_t)MAX(2, llround(srcRect.size.width * scale));
        ph = (size_t)MAX(2, llround(srcRect.size.height * scale));
        if(pw > 960 || ph > 960) {
          double down = 960.0 / (double)MAX(pw, ph);
          pw = (size_t)MAX(2, llround((double)pw * down));
          ph = (size_t)MAX(2, llround((double)ph * down));
        }
      } else {
        double sw = srcRect.size.width >= 1 ? srcRect.size.width : 1280.0;
        double sh = srcRect.size.height >= 1 ? srcRect.size.height : 800.0;
        double down = 160.0 / MAX(sw, sh);
        pw = (size_t)MAX(64, llround(sw * down));
        ph = (size_t)MAX(64, llround(sh * down));
      }
      cfg.width = pw;
      cfg.height = ph;
      cfg.pixelFormat = kCVPixelFormatType_32BGRA;
      cfg.minimumFrameInterval = startVisible ? CMTimeMake(1, 12) : CMTimeMake(2, 1);
      cfg.queueDepth = startVisible ? 2 : 1;
      cfg.showsCursor = NO;
      cfg.capturesAudio = NO;
      if(match) cfg.ignoreShadowsSingleWindow = YES;
      SCStream *stream = [[[SCStream alloc] initWithFilter:filter configuration:cfg delegate:self] autorelease];
      NSError *addErr = nil;
      if(![stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:self.sampleQueue error:&addErr]) {
        dispatch_async(dispatch_get_main_queue(), ^{
          if(self.attachGeneration == gen) {
            self.attaching = NO;
            [self scheduleRetryForSession];
          }
        });
        return;
      }
      uint32_t boundWid = match ? match.windowID : 0;
      CGDirectDisplayID boundDisp = dispMatch ? dispMatch.displayID : 0;
      CGRect boundFrame = match ? match.frame : CGDisplayBounds(dispMatch.displayID);
      dispatch_async(dispatch_get_main_queue(), ^{
        if(self.attachGeneration != gen) {
          [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
          return;
        }
        self.stream = stream;
        self.streamConfig = cfg;
        self.streamingPid = pid;
        self.streamingWindowId = boundWid;
        self.streamingDisplayId = boundDisp;
        self.streamFrame = boundFrame;
        [stream startCaptureWithCompletionHandler:^(NSError *startErr) {
          dispatch_async(dispatch_get_main_queue(), ^{
            if(self.attachGeneration != gen || self.stream != stream) {
              if(!startErr) {
                [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
                [stream stopCaptureWithCompletionHandler:^(NSError *stopErr) { (void)stream; }];
              }
              return;
            }
            self.attaching = NO;
            if(startErr) {
              self.stream = nil;
              self.streamConfig = nil;
              self.streaming = NO;
              self.streamingWindowId = 0;
              self.streamingDisplayId = 0;
              self.streamingPid = 0;
              [self scheduleRetryForSession];
              return;
            }
            self.streaming = YES;
            self.retryCount = 0;
            if(!self.userHidden && !self.panel.isVisible) {
              [self ensurePanelOnPhysicalScreen];
              [self.panel orderFrontRegardless];
              [self setPanelVisibleAtomic:YES];
            }
            [self syncStreamConfiguration];
            [self notifyStateChange];
          });
        }];
      });
    }
  }];
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
  @autoreleasepool {
    if(type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sampleBuffer)) return;
    BOOL shouldDispatch = NO;
    @synchronized(self) {
      if(self.stream == stream && self.panelVisibleFlag && !self.frameDispatchPending) {
        self.frameDispatchPending = YES;
        shouldDispatch = YES;
      }
    }
    if(!shouldDispatch) return;
    NSArray *attachments = (NSArray *)CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, NO);
    NSNumber *statusNum = attachments.count ? attachments[0][SCStreamFrameInfoStatus] : nil;
    CVImageBufferRef imgBuf = ([statusNum isKindOfClass:NSNumber.class] && [statusNum integerValue] == SCFrameStatusComplete)
      ? CMSampleBufferGetImageBuffer(sampleBuffer) : NULL;
    IOSurfaceRef surface = imgBuf ? CVPixelBufferGetIOSurface(imgBuf) : NULL;
    if(!surface) {
      @synchronized(self) { self.frameDispatchPending = NO; }
      return;
    }
    CGSize size = CGSizeMake(CVPixelBufferGetWidth(imgBuf), CVPixelBufferGetHeight(imgBuf));
    CVPixelBufferRetain(imgBuf);
    dispatch_async(dispatch_get_main_queue(), ^{
      if(self.stream == stream && self.panel.isVisible) {
        [self.videoView presentSurface:surface size:size];
      }
      @synchronized(self) { self.frameDispatchPending = NO; }
      CVPixelBufferRelease(imgBuf);
    });
  }
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  dispatch_async(dispatch_get_main_queue(), ^{
    if(self.stream != stream) return;
    NSString *sid = [self.session[@"sessionId"] isKindOfClass:NSString.class] ? [[self.session[@"sessionId"] copy] autorelease] : nil;
    pid_t stoppedPid = self.streamingPid;
    uint32_t stoppedWid = self.streamingWindowId;
    CGDirectDisplayID stoppedDisp = self.streamingDisplayId;
    NSRunningApplication *running = stoppedPid > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:stoppedPid] : nil;
    BOOL pidAlive = running != nil && !running.terminated;
    BOOL sourceAlive = NO;
    if(stoppedWid > 0) sourceAlive = [self windowExistsForId:stoppedWid];
    else if(stoppedDisp > 0) sourceAlive = CGDisplayIsActive(stoppedDisp);
    BOOL isUserStopped = error != nil
      && [error.domain isEqualToString:SCStreamErrorDomain]
      && error.code == SCStreamErrorUserStopped
      && pidAlive
      && sourceAlive
      && !cuIsScreenLocked();
    [self.retryTimer invalidate];
    self.retryTimer = nil;
    self.attachGeneration++;
    self.stream = nil;
    self.streamConfig = nil;
    self.streaming = NO;
    self.attaching = NO;
    self.streamingWindowId = 0;
    self.streamingDisplayId = 0;
    self.streamingPid = 0;
    self.attachingPid = 0;
    self.attachingWindowId = 0;
    self.attachingDisplayId = 0;
    self.streamFrame = CGRectZero;
    self.retryCount = 0;
    [self.videoView clearVideo];
    if(isUserStopped && sid.length) {
      [self.revokedSessionIds addObject:sid];
      [self.panel orderOut:nil];
      [self setPanelVisibleAtomic:NO];
      cuSendJSON(@{ @"command": @"stop_session", @"sessionId": sid, @"reason": @"user_stopped_sharing" });
    } else {
      if(self.panel.isVisible) {
        [self.panel orderOut:nil];
        [self setPanelVisibleAtomic:NO];
      }
      self.videoView.placeholder.stringValue = pidAlive ? @"Reconnecting container view…" : @"App window closed";
      if(self.session && pidAlive) {
        [self scheduleRetryForSession];
      }
    }
    [self notifyStateChange];
  });
}
- (BOOL)updateWithState:(NSDictionary *)state {
  self.state = state;
  NSArray *sessions = [state[@"sessions"] isKindOfClass:NSArray.class] ? state[@"sessions"] : nil;
  NSMutableSet *activeIds = [NSMutableSet set];
  for(NSDictionary *candidate in sessions) {
    if([candidate isKindOfClass:NSDictionary.class] && [candidate[@"sessionId"] isKindOfClass:NSString.class] && [candidate[@"sessionId"] length]) {
      [activeIds addObject:candidate[@"sessionId"]];
    }
  }
  [self.revokedSessionIds intersectSet:activeIds];
  NSDictionary *selected = nil;
  NSInteger priority = -1;
  pid_t front = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  if([state[@"mode"] isEqual:@"ready"] || [state[@"mode"] isEqual:@"paused"]) {
    for(NSDictionary *candidate in sessions) {
      if(![candidate isKindOfClass:NSDictionary.class] || ![candidate[@"sessionId"] isKindOfClass:NSString.class] || ![candidate[@"sessionId"] length] || ![candidate[@"target"] isKindOfClass:NSDictionary.class]) continue;
      if([self.revokedSessionIds containsObject:candidate[@"sessionId"]]) continue;
      if([candidate[@"target"][@"containerEnabled"] isKindOfClass:NSNumber.class] && ![candidate[@"target"][@"containerEnabled"] boolValue]) continue;
      pid_t cpid = cuNumberInt(candidate[@"target"][@"pid"]);
      if(cpid <= 0) continue;
      BOOL active = [candidate[@"action"] isKindOfClass:NSString.class];
      BOOL current = [candidate[@"sessionId"] isEqual:self.session[@"sessionId"]];
      BOOL parked = cuNumberBool(candidate[@"target"][@"parked"]);
      BOOL inFront = cpid == front;
      NSInteger score = (active ? 8 : 0) + (parked ? 4 : 0) + (current ? 2 : 0) + (inFront ? 1 : 0);
      if(score > priority) { selected = candidate; priority = score; }
    }
  }
  if(!selected) {
    [self invalidate];
    return NO;
  }
  BOOL sessionChanged = ![selected[@"sessionId"] isEqual:self.session[@"sessionId"]];
  self.session = selected;
  if(sessionChanged) {
    self.retryCount = 0;
  }
  if(!self.panel) [self buildPanel];
  NSDictionary *target = selected[@"target"];
  NSString *name = [target[@"name"] isKindOfClass:NSString.class] ? target[@"name"] : @"Application";
  BOOL paused = [state[@"mode"] isEqual:@"paused"];
  BOOL parked = cuNumberBool(target[@"parked"]);
  BOOL pending = cuNumberBool(state[@"cleanupPending"]);
  self.titleLabel.stringValue = paused
    ? [name stringByAppendingString:@" · Paused"]
    : parked
      ? [name stringByAppendingString:@" · Container"]
      : [name stringByAppendingString:@" · Shared window"];
  self.statusDot.layer.backgroundColor = paused ? NSColor.systemOrangeColor.CGColor : NSColor.systemPurpleColor.CGColor;
  self.panel.contentView.layer.borderColor = [(paused ? NSColor.systemOrangeColor : NSColor.systemPurpleColor) colorWithAlphaComponent:0.82].CGColor;
  self.returnButton.hidden = !parked;
  self.returnButton.enabled = !pending;
  self.pauseButton.enabled = !pending;
  self.stopButton.enabled = !pending;
  self.pauseButton.image = [NSImage imageWithSystemSymbolName:(paused ? @"play.fill" : @"pause.fill") accessibilityDescription:(paused ? @"Resume computer use" : @"Pause computer use")];
  self.pauseButton.toolTip = paused ? @"Resume computer use" : @"Pause computer use";
  pid_t pid = cuNumberInt(target[@"pid"]);
  uint32_t wantWid = cuNumberUInt32(target[@"windowId"]);
  CGDirectDisplayID wantDisp = cuNumberUInt32(target[@"virtualDisplayId"]);
  BOOL samePendingTarget = !sessionChanged && self.attachingPid == pid && self.attachingWindowId == wantWid && self.attachingDisplayId == wantDisp;
  if(!samePendingTarget) self.retryCount = 0;
  BOOL exhaustedSameTarget = samePendingTarget && !self.streaming && !self.attaching && self.retryTimer == nil && self.retryCount >= 6;
  if(exhaustedSameTarget) {
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if(now - self.lastRearmCheck >= 1.0) {
      self.lastRearmCheck = now;
      if([self pidHasLiveWindow:pid]) {
        self.retryCount = 0;
        exhaustedSameTarget = NO;
      }
    }
  }
  BOOL retryPendingSameTarget = samePendingTarget && (self.retryTimer != nil || exhaustedSameTarget);
  if(![self targetMatchesActiveOrPendingPid:pid windowId:wantWid displayId:wantDisp] && !retryPendingSameTarget) {
    [self attachStreamForSession:selected];
  }
  if(!self.userHidden && !self.panel.isVisible && CGPreflightScreenCaptureAccess()) {
    [self ensurePanelOnPhysicalScreen];
    [self.panel orderFrontRegardless];
    [self setPanelVisibleAtomic:YES];
    [self syncStreamConfiguration];
  }
  return [self isHandlingSession];
}
- (void)updateAgentCursor:(NSDictionary *)data {
  if(![data isKindOfClass:NSDictionary.class]) return;
  if(!self.panel || !self.panel.isVisible || !self.streaming) return;
  if(cuNumberBool(data[@"hide"])) { [self.videoView hideCursor]; return; }
  if(![data[@"x"] isKindOfClass:NSNumber.class] || ![data[@"y"] isKindOfClass:NSNumber.class]) return;
  pid_t dataPid = cuNumberInt(data[@"pid"]);
  if(dataPid > 0 && dataPid != self.streamingPid) return;
  CGRect f = self.streamingWindowId > 0 ? [self liveWindowBoundsForId:self.streamingWindowId] : CGRectZero;
  if(CGRectIsEmpty(f)) f = self.streamingDisplayId > 0 ? CGDisplayBounds(self.streamingDisplayId) : self.streamFrame;
  if(f.size.width < 1 || f.size.height < 1) return;
  self.streamFrame = f;
  double x = [data[@"x"] doubleValue], y = [data[@"y"] doubleValue];
  if(!isfinite(x) || !isfinite(y)) return;
  if(x < f.origin.x || x > CGRectGetMaxX(f) || y < f.origin.y || y > CGRectGetMaxY(f)) return;
  CGFloat nx = (x - f.origin.x) / f.size.width;
  CGFloat ny = (y - f.origin.y) / f.size.height;
  [self.videoView showCursorAtNormX:nx normY:ny click:cuNumberBool(data[@"click"])];
}
- (void)showContainer {
  self.userHidden = NO;
  self.dismissedSessionId = nil;
  if(self.session) {
    if(!self.panel) [self buildPanel];
    [self ensurePanelOnPhysicalScreen];
    [self.panel orderFrontRegardless];
    [self setPanelVisibleAtomic:YES];
    [self syncStreamConfiguration];
    [self notifyStateChange];
  }
}
- (void)hideContainer {
  self.userHidden = YES;
  if([self.session[@"sessionId"] isKindOfClass:NSString.class]) self.dismissedSessionId = self.session[@"sessionId"];
  [self.panel orderOut:nil];
  [self setPanelVisibleAtomic:NO];
  [self syncStreamConfiguration];
  [self notifyStateChange];
}
- (void)hidePressed:(id)sender { [self hideContainer]; }
- (void)pausePressed:(id)sender { cuSend([self.state[@"mode"] isEqual:@"paused"] ? @"resume" : @"pause"); }
- (void)stopPressed:(id)sender {
  NSString *sid = [self.session[@"sessionId"] isKindOfClass:NSString.class] ? self.session[@"sessionId"] : nil;
  if(sid.length) {
    [self.revokedSessionIds addObject:sid];
    cuSendJSON(@{ @"command": @"stop_session", @"sessionId": sid, @"reason": @"user_clicked_stop" });
  } else cuSend(@"stop");
}
- (void)returnWindowPressed:(id)sender {
  NSString *sid = [self.session[@"sessionId"] isKindOfClass:NSString.class] ? self.session[@"sessionId"] : nil;
  if(sid.length) cuSendJSON(@{ @"command": @"unpark_session", @"sessionId": sid });
}
- (void)invalidate {
  [self stopStream];
  [self.panel orderOut:nil];
  [self setPanelVisibleAtomic:NO];
  self.session = nil;
}
- (void)dealloc {
  _panel.delegate = nil;
  [self invalidate];
  if(_sampleQueue) dispatch_release(_sampleQueue);
  [_retryTimer release];
  [_stream release];
  [_streamConfig release];
  [_session release];
  [_panel release];
  [_headerBar release];
  [_statusDot release];
  [_titleLabel release];
  [_returnButton release];
  [_pauseButton release];
  [_stopButton release];
  [_hideButton release];
  [_videoView release];
  [_state release];
  [_dismissedSessionId release];
  [_revokedSessionIds release];
  [_onStateChange release];
  [super dealloc];
}
@end
