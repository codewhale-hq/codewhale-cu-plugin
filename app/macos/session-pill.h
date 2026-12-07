#import <QuartzCore/QuartzCore.h>
#include <math.h>

@interface CUSessionPillButton : NSButton
@end
@implementation CUSessionPillButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface CUSessionPillWindow : NSPanel
@end
@implementation CUSessionPillWindow
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface CUSessionPillController : NSObject
@property(retain) CUSessionPillWindow *panel;
@property(retain) CUSessionPillButton *button;
@property(retain) CUSessionPillButton *stopButton;
@property(retain) NSTimer *timer;
@property(retain) NSDictionary *state;
@property(retain) NSDictionary *session;
@property(assign) id controlTarget;
@property(assign) NSTimeInterval nextGeometryCheck;
@property(assign) dispatch_queue_t geoQueue;
@property(assign) uint64_t geoGeneration;
@property(assign) BOOL geoInFlight;
@property(assign) BOOL unbranded;
- (void)updateWithState:(NSDictionary *)state controlTarget:(id)target;
- (void)invalidate;
@end

@implementation CUSessionPillController
- (instancetype)init {
  self=[super init];
  if(self) {
    _geoQueue=dispatch_queue_create("net.codewhale.computer-use.session-pill",DISPATCH_QUEUE_SERIAL);
    _unbranded=cuInitialUnbrandedSetting();
  }
  return self;
}
- (void)buildPanel {
  self.panel=[[[CUSessionPillWindow alloc] initWithContentRect:NSMakeRect(0,0,188,30) styleMask:NSWindowStyleMaskBorderless|NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO] autorelease];
  self.panel.title=self.unbranded?@"Computer Use":@"Codewhale Computer Use";
  self.panel.opaque=NO; self.panel.backgroundColor=NSColor.clearColor;
  self.panel.hasShadow=YES; self.panel.hidesOnDeactivate=NO;
  self.panel.level=NSFloatingWindowLevel;
  self.panel.sharingType=NSWindowSharingNone;
  self.panel.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces|NSWindowCollectionBehaviorFullScreenAuxiliary|NSWindowCollectionBehaviorIgnoresCycle;
  self.panel.animationBehavior=NSWindowAnimationBehaviorNone;
  self.panel.releasedWhenClosed=NO;
  self.button=[[[CUSessionPillButton alloc] initWithFrame:NSMakeRect(0,0,154,30)] autorelease];
  self.button.title=self.unbranded?@"Computer Use":@"Codewhale"; self.button.target=self; self.button.action=@selector(showMenu:);
  self.panel.contentView.wantsLayer=YES; self.panel.contentView.layer.cornerRadius=15;
  self.panel.contentView.layer.backgroundColor=[NSColor colorWithSRGBRed:0x0D/255.0 green:0x14/255.0 blue:0x22/255.0 alpha:0.95].CGColor;
  self.panel.contentView.layer.borderWidth=1.0;
  self.panel.contentView.layer.borderColor=[NSColor colorWithCalibratedWhite:1.0 alpha:0.14].CGColor;
  self.button.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
  self.button.bordered=NO; self.button.font=[NSFont systemFontOfSize:12 weight:NSFontWeightSemibold];
  self.button.image=[NSImage imageWithSystemSymbolName:@"person.crop.rectangle" accessibilityDescription:nil]?:[NSImage imageWithSystemSymbolName:@"display" accessibilityDescription:nil];
  self.button.imagePosition=NSImageLeft; self.button.contentTintColor=[NSColor colorWithSRGBRed:0xED/255.0 green:0xF1/255.0 blue:0xF7/255.0 alpha:1.0];
  self.button.wantsLayer=YES; self.button.layer.cornerRadius=15;
  self.button.layer.backgroundColor=NSColor.clearColor.CGColor;
  self.button.cell.lineBreakMode=NSLineBreakByTruncatingTail;
  [self.panel.contentView addSubview:self.button];
  self.stopButton=[[[CUSessionPillButton alloc] initWithFrame:NSMakeRect(154,0,34,30)] autorelease];
  self.stopButton.title=@""; self.stopButton.target=self; self.stopButton.action=@selector(stop:);
  self.stopButton.bordered=NO;
  self.stopButton.image=[NSImage imageWithSystemSymbolName:@"stop.fill" accessibilityDescription:nil];
  self.stopButton.contentTintColor=NSColor.whiteColor;
  self.stopButton.accessibilityLabel=@"Stop computer use"; self.stopButton.toolTip=@"Stop computer use";
  [self.panel.contentView addSubview:self.stopButton];
}
- (CGDirectDisplayID)currentVirtualDisplayId {
  NSDictionary *target=[self.session[@"target"] isKindOfClass:NSDictionary.class]?self.session[@"target"]:nil;
  return cuNumberUInt32(target[@"virtualDisplayId"]);
}
- (void)updateWithState:(NSDictionary *)state controlTarget:(id)target {
  self.state=state; self.controlTarget=target;
  self.unbranded=cuStateUnbranded(state);
  NSDictionary *selected=nil; NSInteger priority=-1;
  pid_t front=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  NSArray *sessions=[state[@"sessions"] isKindOfClass:NSArray.class]?state[@"sessions"]:nil;
  if([state[@"mode"] isEqual:@"ready"] || [state[@"mode"] isEqual:@"paused"]) {
    for(NSDictionary *candidate in sessions) {
      if(![candidate isKindOfClass:NSDictionary.class] || ![candidate[@"sessionId"] isKindOfClass:NSString.class] || ![candidate[@"sessionId"] length] || ![candidate[@"target"] isKindOfClass:NSDictionary.class]) continue;
      if(cuNumberBool(candidate[@"target"][@"parked"])) continue;
      pid_t cpid=cuNumberInt(candidate[@"target"][@"pid"]);
      BOOL obsOnly=[candidate[@"mode"] isEqual:@"observing"] || cuNumberBool(candidate[@"target"][@"observedOnly"]);
      if(cpid<=0 && !obsOnly) continue;
      BOOL active=[candidate[@"action"] isKindOfClass:NSString.class];
      BOOL current=[candidate[@"sessionId"] isEqual:self.session[@"sessionId"]];
      BOOL inFront=cpid>0 && cpid==front;
      NSInteger score=(obsOnly?0:8)+(active?4:0)+(inFront?2:0)+(current?1:0);
      if(score>priority) { selected=candidate; priority=score; }
    }
  }
  if(![selected[@"sessionId"] isEqual:self.session[@"sessionId"]] || ![selected[@"target"][@"pid"] isEqual:self.session[@"target"][@"pid"]]) { [self.panel orderOut:nil]; self.nextGeometryCheck=0; self.geoGeneration++; }
  self.session=selected;
  if(!selected) { [self invalidate]; return; }
  if(!self.panel) [self buildPanel];
  NSString *brandName=self.unbranded?@"Computer Use":@"Codewhale Computer Use";
  if(![self.panel.title isEqualToString:brandName]) self.panel.title=brandName;
  NSDictionary *starget=[selected[@"target"] isKindOfClass:NSDictionary.class]?selected[@"target"]:nil;
  NSString *name=[starget[@"name"] isKindOfClass:NSString.class]?starget[@"name"]:@"Application";
  BOOL obsOnly=[selected[@"mode"] isEqual:@"observing"] || cuNumberBool(starget[@"observedOnly"]);
  BOOL pending=cuNumberBool(state[@"cleanupPending"]);
  NSString *status=pending?@"Releasing input":[state[@"mode"] isEqual:@"paused"]?@"Paused":obsOnly?@"Observing":[selected[@"action"] isKindOfClass:NSString.class]?@"Working":@"Connected";
  NSString *nextTitle=[state[@"mode"] isEqual:@"paused"]?@"Paused":obsOnly?[@"Observing " stringByAppendingString:name]:[status isEqual:@"Working"]?[@"Using " stringByAppendingString:name]:[name stringByAppendingString:@" · Ready"];
  if(![self.button.title isEqualToString:nextTitle]) self.button.title=nextTitle;
  if(self.stopButton.enabled!=!pending) self.stopButton.enabled=!pending;
  NSString *nextA11y=[NSString stringWithFormat:@"%@, %@, %@. Open controls",brandName,name,status];
  if(![self.button.accessibilityLabel isEqualToString:nextA11y]) self.button.accessibilityLabel=nextA11y;
  NSString *nextTip=[NSString stringWithFormat:@"%@ · %@",name,status];
  if(![self.button.toolTip isEqualToString:nextTip]) self.button.toolTip=nextTip;
  if(!self.timer) self.timer=[NSTimer scheduledTimerWithTimeInterval:0.75 target:self selector:@selector(tick:) userInfo:nil repeats:YES];
  [self tick:nil];
}
- (void)placePanelAtFrame:(NSRect)frame {
  if(!self.panel) return;
  if(NSEqualRects(self.panel.frame,frame) && self.panel.isVisible) return;
  [self.panel setFrame:frame display:YES];
  [self.panel orderFrontRegardless];
}
- (void)showFallback {
  NSDictionary *target=[self.session[@"target"] isKindOfClass:NSDictionary.class]?self.session[@"target"]:nil;
  if(cuNumberBool(target[@"parked"])) { [self.panel orderOut:nil]; return; }
  NSScreen *screen=cuPhysicalScreen(nil,[self currentVirtualDisplayId]);
  if(!screen) { [self.panel orderOut:nil]; return; }
  NSRect visible=screen.visibleFrame;
  [self placePanelAtFrame:NSMakeRect(NSMaxX(visible)-200,NSMaxY(visible)-42,188,30)];
}
- (void)applyWindowBounds:(CGRect)bounds {
  if(!NSScreen.screens.count) { [self showFallback]; return; }
  CGFloat top=NSMaxY(NSScreen.screens.firstObject.frame);
  NSRect appFrame=NSMakeRect(bounds.origin.x,top-CGRectGetMaxY(bounds),bounds.size.width,bounds.size.height);
  CGDirectDisplayID vdid=[self currentVirtualDisplayId];
  NSScreen *screen=nil;
  for(NSScreen *candidate in NSScreen.screens) {
    if(cuIsVirtualDisplayID(cuScreenDisplayID(candidate),vdid)) continue;
    if(NSIntersectsRect(candidate.visibleFrame,appFrame) && (!screen || NSWidth(NSIntersectionRect(candidate.visibleFrame,appFrame))*NSHeight(NSIntersectionRect(candidate.visibleFrame,appFrame))>NSWidth(NSIntersectionRect(screen.visibleFrame,appFrame))*NSHeight(NSIntersectionRect(screen.visibleFrame,appFrame)))) screen=candidate;
  }
  if(!screen) { [self showFallback]; return; }
  NSRect visible=screen.visibleFrame;
  CGFloat y=NSMaxY(appFrame)+5, x=NSMinX(appFrame)+12;
  if(y+30>NSMaxY(visible)) {
    if(NSWidth(appFrame)<284) { [self showFallback]; return; }
    y=NSMaxY(appFrame)-34; x=NSMinX(appFrame)+84;
  }
  x=MAX(NSMinX(visible)+4,MIN(x,NSMaxX(visible)-192));
  NSRect frame=NSMakeRect(x,y,188,30);
  if(!NSContainsRect(visible,frame)) { [self showFallback]; return; }
  [self placePanelAtFrame:frame];
}
- (void)tick:(NSTimer *)timer {
  NSTimeInterval now=NSProcessInfo.processInfo.systemUptime;
  if(now<self.nextGeometryCheck || self.geoInFlight) return;
  self.nextGeometryCheck=now+(self.panel.visible?0.75:1.5);
  NSDictionary *target=[self.session[@"target"] isKindOfClass:NSDictionary.class]?self.session[@"target"]:nil;
  if(cuNumberBool(target[@"parked"])) { [self.panel orderOut:nil]; return; }
  pid_t pid=cuNumberInt(target[@"pid"]);
  if(pid<=0) { [self showFallback]; return; }
  NSRunningApplication *running=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if(!running || running.terminated) { [self.panel orderOut:nil]; return; }
  if(running.hidden || !AXIsProcessTrusted()) { [self showFallback]; return; }
  self.geoInFlight=YES;
  uint64_t gen=self.geoGeneration;
  pid_t ownPid=getpid();
  dispatch_async(self.geoQueue,^{
    @autoreleasepool {
      AXUIElementRef app=AXUIElementCreateApplication(pid);
      AXUIElementSetMessagingTimeout(app,0.04);
      CFTypeRef window=NULL;
      AXError result=AXUIElementCopyAttributeValue(app,kAXFocusedWindowAttribute,&window);
      if(result!=kAXErrorSuccess || !window) {
        if(window) CFRelease(window); window=NULL;
        result=AXUIElementCopyAttributeValue(app,kAXMainWindowAttribute,&window);
      }
      CFRelease(app);
      BOOL valid=NO;
      CGPoint origin=CGPointZero; CGSize size=CGSizeZero;
      if(result==kAXErrorSuccess && window && CFGetTypeID(window)==AXUIElementGetTypeID()) {
        AXUIElementSetMessagingTimeout((AXUIElementRef)window,0.04);
        CFArrayRef values=NULL;
        result=AXUIElementCopyMultipleAttributeValues((AXUIElementRef)window,(CFArrayRef)@[(NSString *)kAXPositionAttribute,(NSString *)kAXSizeAttribute,(NSString *)kAXMinimizedAttribute],kAXCopyMultipleAttributeOptionStopOnError,&values);
        if(result==kAXErrorSuccess && values && CFArrayGetCount(values)==3) {
          CFTypeRef position=CFArrayGetValueAtIndex(values,0), dimensions=CFArrayGetValueAtIndex(values,1), minimized=CFArrayGetValueAtIndex(values,2);
          valid=CFGetTypeID(position)==AXValueGetTypeID() && CFGetTypeID(dimensions)==AXValueGetTypeID() && CFGetTypeID(minimized)==CFBooleanGetTypeID() && !CFBooleanGetValue((CFBooleanRef)minimized) && AXValueGetValue((AXValueRef)position,kAXValueCGPointType,&origin) && AXValueGetValue((AXValueRef)dimensions,kAXValueCGSizeType,&size);
        }
        if(values) CFRelease(values);
      }
      if(window) CFRelease(window);
      BOOL useBounds=NO;
      CGRect bounds=CGRectZero;
      if(valid && isfinite(origin.x) && isfinite(origin.y) && isfinite(size.width) && isfinite(size.height) && size.width>=170 && size.height>=40) {
        bounds=CGRectMake(origin.x,origin.y,size.width,size.height);
        CFArrayRef windows=CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID);
        BOOL onScreen=NO, covered=NO;
        CGRect edge=CGRectMake(origin.x+12,origin.y,MIN(size.width-24,240),36);
        for(NSDictionary *info in (NSArray *)windows) {
          if(cuIsSharingIndicatorCGWindow(info)) continue;
          id alphaObj=info[(id)kCGWindowAlpha];
          if([alphaObj isKindOfClass:NSNumber.class] && [alphaObj doubleValue]<=0) continue;
          CGRect frame=CGRectZero;
          if(!CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)info[(id)kCGWindowBounds],&frame)) continue;
          pid_t owner=cuNumberInt(info[(id)kCGWindowOwnerPID]);
          if(owner==pid && fabs(frame.origin.x-origin.x)<2 && fabs(frame.origin.y-origin.y)<2 && fabs(frame.size.width-size.width)<2 && fabs(frame.size.height-size.height)<2) { onScreen=YES; break; }
          if(owner!=ownPid && cuNumberInt(info[(id)kCGWindowLayer])==0 && CGRectIntersectsRect(frame,edge)) covered=YES;
        }
        if(windows) CFRelease(windows);
        useBounds=onScreen && !covered;
      }
      dispatch_async(dispatch_get_main_queue(),^{
        self.geoInFlight=NO;
        if(self.geoGeneration!=gen || !self.session) return;
        if(useBounds) [self applyWindowBounds:bounds];
        else [self showFallback];
      });
    }
  });
}
- (void)showMenu:(id)sender {
  if(!self.session) return;
  NSMenu *menu=[[[NSMenu alloc] initWithTitle:self.unbranded?@"Computer Use":@"Codewhale Computer Use"] autorelease]; menu.autoenablesItems=NO;
  NSMenuItem *label=[menu addItemWithTitle:self.button.toolTip?:@"Computer Use" action:nil keyEquivalent:@""]; label.enabled=NO;
  [menu addItem:NSMenuItem.separatorItem];
  BOOL pending=cuNumberBool(self.state[@"cleanupPending"]);
  NSMenuItem *pause=[menu addItemWithTitle:[self.state[@"mode"] isEqual:@"paused"]?@"Resume computer use":@"Pause computer use" action:@selector(pause:) keyEquivalent:@""]; pause.target=self; pause.enabled=!pending;
  NSMenuItem *stop=[menu addItemWithTitle:@"Stop computer use" action:@selector(stop:) keyEquivalent:@""]; stop.target=self; stop.enabled=!pending;
  [menu addItem:NSMenuItem.separatorItem];
  NSMenuItem *setup=[menu addItemWithTitle:@"Computer Use…" action:@selector(show:) keyEquivalent:@""]; setup.target=self.controlTarget;
  [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0,NSHeight(self.button.bounds)) inView:self.button];
}
- (void)pause:(id)sender { cuSend([self.state[@"mode"] isEqual:@"paused"]?@"resume":@"pause"); }
- (void)stop:(id)sender { cuSend(@"stop"); }
- (void)invalidate { self.geoGeneration++; [self.timer invalidate]; self.timer=nil; [self.panel orderOut:nil]; self.session=nil; self.nextGeometryCheck=0; }
- (void)dealloc {
  [_timer invalidate];
  [_timer release];
  [_panel orderOut:nil];
  [_panel release];
  [_button release];
  [_stopButton release];
  [_state release];
  [_session release];
  if(_geoQueue) dispatch_release(_geoQueue);
  [super dealloc];
}
@end
