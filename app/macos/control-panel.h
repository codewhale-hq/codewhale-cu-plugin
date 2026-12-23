// Native setup and safety controls. Commands travel only over the inherited
// parent/child socketpair; they are deliberately absent from the MCP surface.
#include <sys/socket.h>
#include <math.h>

static int cuControlFD=-1;
static NSMutableData *cuControlBuffer;
static NSMutableData *cuControlOutput;
static dispatch_source_t cuControlReader;
static dispatch_source_t cuControlWriter;
static BOOL cuControlWriterSuspended=YES;
static int cuControlOpenSources=0;
static void cuFlushControl(void) {
  while(cuControlFD>=0 && cuControlOutput.length) {
    ssize_t sent=write(cuControlFD,cuControlOutput.bytes,cuControlOutput.length);
    if(sent>0) [cuControlOutput replaceBytesInRange:NSMakeRange(0,(NSUInteger)sent) withBytes:NULL length:0];
    else if(sent<0 && errno==EINTR) continue;
    else if(sent<0 && (errno==EAGAIN || errno==EWOULDBLOCK)) break;
    else { [cuControlOutput setLength:0]; shutdown(cuControlFD,SHUT_RDWR); break; }
  }
  if(!cuControlWriter) return;
  if(cuControlOutput.length && cuControlWriterSuspended) { cuControlWriterSuspended=NO; dispatch_resume(cuControlWriter); }
  else if(!cuControlOutput.length && !cuControlWriterSuspended) { cuControlWriterSuspended=YES; dispatch_suspend(cuControlWriter); }
}
static void cuSendJSON(NSDictionary *payload) {
  if(cuControlFD<0) return;
  NSData *json=[NSJSONSerialization dataWithJSONObject:payload options:0 error:nil]; if(!json) return;
  if(!cuControlOutput) cuControlOutput=[NSMutableData new];
  if(json.length>=65536 || cuControlOutput.length+json.length+1>262144) { shutdown(cuControlFD,SHUT_RDWR); return; }
  [cuControlOutput appendData:json]; [cuControlOutput appendBytes:"\n" length:1];
  cuFlushControl();
}
static NSString *cuScreenRecordingApp(void) {
  NSString *outer=nil;
  for(NSString *part in NSBundle.mainBundle.bundlePath.pathComponents) if([part.pathExtension isEqualToString:@"app"]) { outer=part; break; }
  return [outer isEqualToString:NSBundle.mainBundle.bundlePath.lastPathComponent]?nil:outer.stringByDeletingPathExtension;
}
static void cuSend(NSString *command) { cuSendJSON(@{@"command":command}); }
static NSTextField *cuLabel(NSString *text, CGFloat size, NSFontWeight weight) {
  NSTextField *label=[NSTextField wrappingLabelWithString:text];
  label.font=[NSFont systemFontOfSize:size weight:weight];
  label.translatesAutoresizingMaskIntoConstraints=NO;
  return label;
}
static NSStackView *cuStack(NSArray *views, NSUserInterfaceLayoutOrientation orientation, CGFloat spacing) {
  NSStackView *stack=[NSStackView stackViewWithViews:views];
  stack.orientation=orientation; stack.spacing=spacing; stack.alignment=orientation==NSUserInterfaceLayoutOrientationVertical?NSLayoutAttributeLeading:NSLayoutAttributeCenterY;
  stack.translatesAutoresizingMaskIntoConstraints=NO; return stack;
}
static NSButton *cuButton(NSString *title, id target, SEL action) {
  NSButton *button=[NSButton buttonWithTitle:title target:target action:action];
  button.bezelStyle=NSBezelStyleRounded; button.controlSize=NSControlSizeRegular; return button;
}
static NSView *cuSeparator(void) {
  NSBox *line=[[NSBox new] autorelease]; line.boxType=NSBoxSeparator; line.translatesAutoresizingMaskIntoConstraints=NO; return line;
}
static BOOL cuNumberBool(id value) {
  return [value isKindOfClass:NSNumber.class] && [value boolValue];
}
static int cuNumberInt(id value) {
  return [value isKindOfClass:NSNumber.class] ? [value intValue] : 0;
}
static uint32_t cuNumberUInt32(id value) {
  return [value isKindOfClass:NSNumber.class] ? [value unsignedIntValue] : 0u;
}
static double cuNumberDouble(id value, double fallback) {
  if(![value isKindOfClass:NSNumber.class]) return fallback;
  double v=[value doubleValue];
  return isfinite(v) ? v : fallback;
}
static CGDirectDisplayID cuScreenDisplayID(NSScreen *screen) {
  if(!screen) return 0;
  return cuNumberUInt32(screen.deviceDescription[@"NSScreenNumber"]);
}
static BOOL cuIsVirtualDisplayID(CGDirectDisplayID did, CGDirectDisplayID knownVirtualId) {
  if(!did) return NO;
  if(knownVirtualId && did==knownVirtualId) return YES;
  uint32_t vendor=CGDisplayVendorNumber(did);
  uint32_t model=CGDisplayModelNumber(did);
  return (vendor==0xC0DEu && model==0x0001u) || (vendor==0x5748u && model==0x4355u);
}
static NSScreen *cuPhysicalScreen(NSScreen *preferred, CGDirectDisplayID knownVirtualId) {
  if(preferred && !cuIsVirtualDisplayID(cuScreenDisplayID(preferred), knownVirtualId)) return preferred;
  NSScreen *mainScreen=NSScreen.mainScreen;
  if(mainScreen && !cuIsVirtualDisplayID(cuScreenDisplayID(mainScreen), knownVirtualId)) return mainScreen;
  for(NSScreen *s in NSScreen.screens) {
    if(!cuIsVirtualDisplayID(cuScreenDisplayID(s), knownVirtualId)) return s;
  }
  return preferred ?: mainScreen ?: NSScreen.screens.firstObject;
}
static BOOL cuIsScreenLocked(void) {
  CFDictionaryRef dict=CGSessionCopyCurrentDictionary();
  if(!dict) return NO;
  BOOL locked=cuNumberBool(((NSDictionary *)dict)[@"CGSSessionScreenIsLocked"]);
  CFRelease(dict);
  return locked;
}
static BOOL cuIsSharingIndicatorCGWindow(NSDictionary *w) {
  if(![w isKindOfClass:NSDictionary.class]) return NO;
  if(cuNumberInt(w[(id)kCGWindowLayer])!=0) return NO;
  CGRect b=CGRectZero;
  if(!CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)w[(id)kCGWindowBounds],&b)) return NO;
  if(b.size.width<10 || b.size.height<10 || b.size.width>120 || b.size.height>40) return NO;
  id name=w[(id)kCGWindowName];
  return [name isKindOfClass:NSString.class] && [name isEqual:@"Window"];
}
static BOOL cuInitialDemoModeSetting(void) {
  NSString *env=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_DEMO_MODE"];
  if(env.length) {
    NSString *lower=[[env stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) return NO;
  }
  NSString *dir=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_STATE_DIR"];
  if(!dir.length) dir=[NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu"];
  NSData *data=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"settings.json"]];
  if(!data) return NO;
  NSDictionary *parsed=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return [parsed isKindOfClass:NSDictionary.class] && cuNumberBool(parsed[@"demoMode"]);
}
static BOOL cuInitialUnbrandedSetting(void) {
  NSString *env=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_UNBRANDED"];
  if(env.length) {
    NSString *lower=[[env stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) return NO;
  }
  if(cuInitialDemoModeSetting()) return YES;
  NSString *dir=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_STATE_DIR"];
  if(!dir.length) dir=[NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu"];
  NSData *data=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"settings.json"]];
  if(!data) return NO;
  NSDictionary *parsed=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return [parsed isKindOfClass:NSDictionary.class] && cuNumberBool(parsed[@"unbranded"]);
}
static BOOL cuStateDemoMode(NSDictionary *state) {
  if(![state isKindOfClass:NSDictionary.class]) return cuInitialDemoModeSetting();
  if([state[@"demoMode"] isKindOfClass:NSNumber.class]) return [state[@"demoMode"] boolValue];
  NSDictionary *settings=[state[@"settings"] isKindOfClass:NSDictionary.class]?state[@"settings"]:nil;
  if(settings && [settings[@"demoMode"] isKindOfClass:NSNumber.class]) return [settings[@"demoMode"] boolValue];
  return NO;
}
static BOOL cuStateUnbranded(NSDictionary *state) {
  if(![state isKindOfClass:NSDictionary.class]) return cuInitialUnbrandedSetting();
  if([state[@"unbranded"] isKindOfClass:NSNumber.class]) return [state[@"unbranded"] boolValue];
  NSDictionary *settings=[state[@"settings"] isKindOfClass:NSDictionary.class]?state[@"settings"]:nil;
  if(settings && [settings[@"unbranded"] isKindOfClass:NSNumber.class]) return [settings[@"unbranded"] boolValue];
  return cuStateDemoMode(state);
}

#include "host-trust.h"
#include "consent-panel.h"
#include "session-pill.h"
#include "container-preview.h"

@interface CUControlDocumentView : NSView
@end
@implementation CUControlDocumentView
- (BOOL)isFlipped { return YES; }
@end

@interface CUControlWindow : NSWindow
@end
@implementation CUControlWindow
- (BOOL)makeFirstResponder:(NSResponder *)responder {
  BOOL accepted=[super makeFirstResponder:responder];
  if(accepted && [responder isKindOfClass:NSView.class]) [(NSView *)responder scrollRectToVisible:[(NSView *)responder bounds]];
  return accepted;
}
@end

@interface CUControlPanel : NSObject <NSMenuDelegate, NSWindowDelegate>
@property(retain) CUConsentPanel *consent;
@property(retain) CUSessionPillController *sessionPill;
@property(retain) id containerPreview;
@property(retain) NSStatusItem *item;
@property(retain) NSTimer *timer;
@property(retain) NSWindow *window;
@property(retain) NSScrollView *bodyScroll;
@property(retain) NSView *bodyDocument;
@property(retain) NSStackView *body;
@property(retain) NSTextField *accessStatus;
@property(retain) NSTextField *screenStatus;
@property(retain) NSTextField *activity;
@property(retain) NSTextField *targets;
@property(retain) NSTextField *checkResult;
@property(retain) NSTextField *errorLabel;
@property(retain) NSTextField *updateStatus;
@property(retain) NSTextField *trustError;
@property(retain) NSStackView *hostRows;
@property(retain) NSScrollView *hostsScroll;
@property(retain) NSLayoutConstraint *hostsHeight;
@property(retain) NSDictionary *renderedHosts;
@property(retain) LAContext *trustAuthContext;
@property(copy) NSString *trustActionError;
@property(retain) NSButton *accessButton;
@property(retain) NSButton *screenButton;
@property(retain) NSButton *checkButton;
@property(retain) NSButton *focusButton;
@property(retain) NSButton *pauseButton;
@property(retain) NSButton *stopButton;
@property(retain) NSButton *updateButton;
@property(retain) NSMenuItem *statusHeaderItem;
@property(retain) NSMenuItem *focusAppItem;
@property(retain) NSMenuItem *previewItem;
@property(retain) NSMenuItem *containerItem;
@property(retain) NSMenuItem *pauseItem;
@property(retain) NSMenuItem *stopItem;
@property(retain) NSMenuItem *modeWindowItem;
@property(retain) NSMenuItem *modeVirtualItem;
@property(retain) NSMenuItem *modeOffItem;
@property(retain) NSMenuItem *menuBarLabelItem;
@property(retain) NSMenuItem *agentCursorItem;
@property(retain) NSMenuItem *reduceMotionItem;
@property(retain) NSMenuItem *autoPreviewItem;
@property(retain) NSMenuItem *unbrandedItem;
@property(retain) NSMenuItem *demoModeItem;
@property(retain) NSPopUpButton *modePopup;
@property(retain) NSTextField *modeDetail;
@property(retain) NSPopUpButton *approvalPopup;
@property(retain) NSTextField *approvalDetail;
@property(retain) NSButton *menuBarLabelCheck;
@property(retain) NSButton *agentCursorCheck;
@property(retain) NSButton *reduceMotionCheck;
@property(retain) NSButton *autoPreviewCheck;
@property(retain) NSButton *unbrandedCheck;
@property(retain) NSButton *demoModeCheck;
@property(retain) NSImageView *headerIconView;
@property(retain) NSTextField *bylineLabel;
@property(retain) NSButton *helpButton;
@property(retain) LAContext *approvalAuthContext;
@property(copy) NSString *activeSessionId;
@property(assign) BOOL agentCursorEnabled;
@property(assign) BOOL reduceMotionEnabled;
@property(assign) BOOL unbrandedEnabled;
@property(assign) BOOL demoModeEnabled;
@property(copy) void (^onBrandingChange)(BOOL unbranded);
@property(copy) void (^onDemoModeChange)(BOOL demoMode);
@property(retain) NSDictionary *state;
@property(retain) NSDictionary *renderedState;
@property(retain) NSStackView *setupSection;
@property(retain) NSStackView *prefsSection;
@property(retain) NSStackView *settingsSection;
@property(retain) NSStackView *activityButtons;
@property(retain) NSButton *settingsButton;
@property(retain) NSButton *historyButton;
@property(assign) BOOL settingsVisible;
- (void)start;
- (void)show:(id)sender;
- (void)tick:(NSTimer *)timer;
- (void)drain;
- (void)renderHosts;
- (void)syncContainerUI;
- (void)layoutWindow;
@end
@implementation CUControlPanel
- (NSString *)shortMenuLabel:(NSString *)raw limit:(NSUInteger)limit {
  if(![raw isKindOfClass:NSString.class]) return @"";
  NSString *trimmed=[raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
  if(trimmed.length<=limit) return trimmed;
  return [[trimmed substringToIndex:MAX((NSUInteger)1,limit-1)] stringByAppendingString:@"…"];
}
- (NSColor *)statusDotColorWithR:(uint8_t)r g:(uint8_t)g b:(uint8_t)b {
  return [NSColor colorWithSRGBRed:(CGFloat)r/255.0 green:(CGFloat)g/255.0 blue:(CGFloat)b/255.0 alpha:1.0];
}
- (void)updateStatusBarWithMode:(NSString *)mode ready:(BOOL)ready pending:(BOOL)pending setupRequired:(BOOL)setupRequired waiting:(BOOL)waiting running:(BOOL)running foreground:(BOOL)foreground observing:(BOOL)observing activeAppName:(NSString *)activeAppName sessionCount:(NSUInteger)sessionCount showLabel:(BOOL)showLabel {
  NSStatusBarButton *btn=self.item.button;
  if(!btn) return;
  if(ready && !pending && !setupRequired && !waiting && (sessionCount==0 || self.demoModeEnabled)) {
    btn.attributedTitle=[[[NSAttributedString alloc] initWithString:@""] autorelease];
    btn.imagePosition=NSImageOnly;
    btn.accessibilityLabel=self.unbrandedEnabled?@"Computer Use, Ready":@"Codewhale Computer Use, Ready";
    return;
  }
  NSColor *dotColor=[self statusDotColorWithR:0x6A g:0xD0 b:0xB0];
  NSString *shortText=@"";
  if(setupRequired) {
    dotColor=[self statusDotColorWithR:0xF5 g:0xA6 b:0x23];
    shortText=@"Setup";
  } else if(pending) {
    dotColor=[self statusDotColorWithR:0xF5 g:0xA6 b:0x23];
    shortText=@"Stopping";
  } else if(waiting) {
    dotColor=[self statusDotColorWithR:0xF5 g:0xA6 b:0x23];
    shortText=@"Approve";
  } else if([mode isEqual:@"paused"]) {
    dotColor=[self statusDotColorWithR:0xF5 g:0xA6 b:0x23];
    shortText=@"Paused";
  } else if([mode isEqual:@"stopped"]) {
    dotColor=[self statusDotColorWithR:0xF0 g:0x6A b:0x6A];
    shortText=@"Stopped";
  } else {
    if(foreground) dotColor=[self statusDotColorWithR:0xF5 g:0xA6 b:0x23];
    else if(observing) dotColor=[self statusDotColorWithR:0x5B g:0xB8 b:0xF5];
    else if(running) dotColor=[self statusDotColorWithR:0x69 g:0xDA b:0xE4];
    else dotColor=[self statusDotColorWithR:0x6A g:0xD0 b:0xB0];
    if(observing) shortText=activeAppName.length?[NSString stringWithFormat:@"Viewing %@",[self shortMenuLabel:activeAppName limit:12]]:@"Observing";
    else shortText=[self shortMenuLabel:(activeAppName.length?activeAppName:@"Active") limit:14];
  }
  NSMutableAttributedString *attr=[[[NSMutableAttributedString alloc] init] autorelease];
  NSAttributedString *dot=[[[NSAttributedString alloc] initWithString:@" ●" attributes:@{
    NSFontAttributeName:[NSFont systemFontOfSize:9.5 weight:NSFontWeightBold],
    NSForegroundColorAttributeName:dotColor,
    NSBaselineOffsetAttributeName:@0.5
  }] autorelease];
  [attr appendAttributedString:dot];
  if(showLabel && shortText.length) {
    NSAttributedString *label=[[[NSAttributedString alloc] initWithString:[@" " stringByAppendingString:shortText] attributes:@{
      NSFontAttributeName:[NSFont menuBarFontOfSize:12]
    }] autorelease];
    [attr appendAttributedString:label];
  }
  btn.attributedTitle=attr;
  btn.imagePosition=NSImageLeft;
  btn.accessibilityLabel=[NSString stringWithFormat:@"%@, %@",self.unbrandedEnabled?@"Computer Use":@"Codewhale Computer Use",shortText.length?shortText:@"Active"];
}
- (NSImage *)menuBarImageForUnbranded:(BOOL)unbranded {
  NSImage *mark=nil;
  if(unbranded) {
    mark=[NSImage imageWithSystemSymbolName:@"desktopcomputer" accessibilityDescription:@"Computer Use"];
    if(!mark) mark=[NSImage imageWithSystemSymbolName:@"cursorarrow.rays" accessibilityDescription:@"Computer Use"];
    if(!mark) mark=[NSImage imageWithSystemSymbolName:@"cursorarrow" accessibilityDescription:@"Computer Use"];
    if(mark) {
      NSImageSymbolConfiguration *cfg=[NSImageSymbolConfiguration configurationWithPointSize:15 weight:NSFontWeightRegular];
      NSImage *configured=[mark imageWithSymbolConfiguration:cfg];
      if(configured) mark=configured;
      mark.template=YES;
    }
  } else {
    NSString *iconPath=[NSBundle.mainBundle pathForResource:@"MenuBarIcon" ofType:@"png"];
    if(iconPath.length) mark=[[[NSImage alloc] initWithContentsOfFile:iconPath] autorelease];
    if(!mark) mark=[NSImage imageWithSystemSymbolName:@"cursorarrow" accessibilityDescription:@"Computer Use"];
    mark.size=NSMakeSize(18,18);
    mark.template=YES;
  }
  return mark;
}
- (NSImage *)panelHeaderImageForUnbranded:(BOOL)unbranded {
  if(unbranded) {
    NSImage *sym=[NSImage imageWithSystemSymbolName:@"desktopcomputer" accessibilityDescription:@"Computer Use"];
    if(!sym) sym=[NSImage imageWithSystemSymbolName:@"macwindow" accessibilityDescription:@"Computer Use"];
    if(sym) {
      NSImageSymbolConfiguration *cfg=[NSImageSymbolConfiguration configurationWithPointSize:24 weight:NSFontWeightMedium];
      NSImage *configured=[sym imageWithSymbolConfiguration:cfg];
      if(configured) sym=configured;
      return sym;
    }
  }
  NSString *appIconPath=[NSBundle.mainBundle pathForResource:@"AppIcon" ofType:@"icns"];
  NSImage *appIcon=appIconPath.length?[[[NSImage alloc] initWithContentsOfFile:appIconPath] autorelease]:nil;
  return appIcon?:[NSImage imageNamed:NSImageNameApplicationIcon];
}
- (void)applyBranding:(BOOL)unbranded {
  self.unbrandedEnabled=unbranded;
  if(self.item.button) {
    self.item.button.image=[self menuBarImageForUnbranded:unbranded];
  }
  if(self.agentCursorItem) {
    self.agentCursorItem.title=unbranded?@"Show agent cursor":@"Show Codewhale cursor";
  }
  if(self.agentCursorCheck) {
    self.agentCursorCheck.title=unbranded?@"Show animated agent cursor":@"Show animated Codewhale cursor";
  }
  if(self.headerIconView) {
    self.headerIconView.image=[self panelHeaderImageForUnbranded:unbranded];
  }
  if(self.bylineLabel) {
    self.bylineLabel.hidden=unbranded;
  }
  if(self.helpButton) {
    self.helpButton.hidden=unbranded;
    self.helpButton.enabled=!unbranded;
  }
  if(self.consent) {
    self.consent.unbranded=unbranded;
  }
  if(self.onBrandingChange) {
    self.onBrandingChange(unbranded);
  }
}
- (NSString *)modeDescriptionFor:(NSString *)cmode {
  if([cmode isEqual:@"virtual"]) return @"Parks windows on a virtual monitor. Automatically falls back to Background Window on mirrored displays.";
  if([cmode isEqual:@"off"]) return @"Controls apps directly without container isolation or automatic window-sharing streams.";
  return @"Works behind your active app with zero display changes, zero desktop flicker, and instant Click-to-Focus.";
}
- (NSString *)approvalDescriptionFor:(NSString *)approval {
  if([approval isEqual:@"strict"]) return @"Strict: asks for Touch ID or your Mac password before operating each app.";
  return @"Standard: starts without prompting per app. Pause or Stop ends access immediately.";
}
- (void)sendSettingPatch:(NSDictionary *)patch {
  if(cuControlFD<0 || !patch.count) return;
  cuSendJSON(@{@"command":@"set_settings",@"settings":patch});
}
- (NSView *)permissionRow:(NSString *)name detail:(NSString *)detail status:(NSTextField **)status button:(NSButton **)button action:(SEL)action {
  *status=cuLabel(@"Checking…",12,NSFontWeightRegular); (*status).textColor=NSColor.secondaryLabelColor;
  NSStackView *text=cuStack(@[cuLabel(name,13,NSFontWeightSemibold),*status],NSUserInterfaceLayoutOrientationVertical,3);
  *button=cuButton(@"Open Settings",self,action); (*button).accessibilityLabel=[@"Set up " stringByAppendingString:name];
  NSStackView *row=cuStack(@[text,*button],NSUserInterfaceLayoutOrientationHorizontal,16);
  [text setContentHuggingPriority:100 forOrientation:NSLayoutConstraintOrientationHorizontal];
  [(*button).widthAnchor constraintEqualToConstant:112].active=YES;
  [text.widthAnchor constraintEqualToConstant:304].active=YES;
  [row.widthAnchor constraintEqualToConstant:432].active=YES;
  row.toolTip=detail; return row;
}
- (void)start {
  self.agentCursorEnabled=YES;
  self.reduceMotionEnabled=NO;
  self.demoModeEnabled=cuInitialDemoModeSetting();
  self.unbrandedEnabled=cuInitialUnbrandedSetting();
  self.item=[NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  self.item.button.image=[self menuBarImageForUnbranded:self.unbrandedEnabled];
  self.item.button.imagePosition=NSImageOnly;
  self.item.button.accessibilityLabel=self.unbrandedEnabled?@"Computer Use":@"Codewhale Computer Use";
  NSMenu *menu=[[NSMenu new] autorelease];
  menu.autoenablesItems=NO;
  self.statusHeaderItem=[menu addItemWithTitle:@"Connecting…" action:nil keyEquivalent:@""];
  self.statusHeaderItem.enabled=NO;
  self.focusAppItem=[menu addItemWithTitle:@"Focus active app" action:@selector(focusActiveApp:) keyEquivalent:@""];
  self.focusAppItem.target=self; self.focusAppItem.hidden=YES; self.focusAppItem.enabled=NO;
  self.containerItem=[menu addItemWithTitle:@"Show mini preview" action:@selector(toggleContainerPreview:) keyEquivalent:@""];
  self.containerItem.target=self; self.containerItem.enabled=NO;
  self.previewItem=[menu addItemWithTitle:@"Close legacy preview" action:@selector(dismissPreview:) keyEquivalent:@""];
  self.previewItem.target=NSApp.delegate; self.previewItem.enabled=NO; self.previewItem.hidden=YES;
  [menu addItem:NSMenuItem.separatorItem];
  self.pauseItem=[menu addItemWithTitle:@"Pause" action:@selector(pause:) keyEquivalent:@""]; self.pauseItem.target=self;
  self.stopItem=[menu addItemWithTitle:@"Stop computer use" action:@selector(stop:) keyEquivalent:@""]; self.stopItem.target=self;
  [menu addItem:NSMenuItem.separatorItem];
  NSMenuItem *modeMenuRoot=[menu addItemWithTitle:@"Background mode" action:nil keyEquivalent:@""];
  NSMenu *modeSubmenu=[[NSMenu new] autorelease];
  modeSubmenu.autoenablesItems=NO;
  self.modeWindowItem=[modeSubmenu addItemWithTitle:@"Background Window (Recommended)" action:@selector(selectContainerModeMenu:) keyEquivalent:@""];
  self.modeWindowItem.target=self; self.modeWindowItem.tag=0; self.modeWindowItem.state=NSControlStateValueOn;
  self.modeVirtualItem=[modeSubmenu addItemWithTitle:@"Virtual Display (Experimental)" action:@selector(selectContainerModeMenu:) keyEquivalent:@""];
  self.modeVirtualItem.target=self; self.modeVirtualItem.tag=1;
  self.modeOffItem=[modeSubmenu addItemWithTitle:@"Direct (No Container)" action:@selector(selectContainerModeMenu:) keyEquivalent:@""];
  self.modeOffItem.target=self; self.modeOffItem.tag=2;
  modeMenuRoot.submenu=modeSubmenu;
  self.menuBarLabelItem=[menu addItemWithTitle:@"Show active app in menu bar" action:@selector(toggleMenuBarLabel:) keyEquivalent:@""];
  self.menuBarLabelItem.target=self; self.menuBarLabelItem.state=NSControlStateValueOn;
  self.agentCursorItem=[menu addItemWithTitle:self.unbrandedEnabled?@"Show agent cursor":@"Show Codewhale cursor" action:@selector(toggleAgentCursor:) keyEquivalent:@""];
  self.agentCursorItem.target=self; self.agentCursorItem.state=NSControlStateValueOn;
  self.reduceMotionItem=[menu addItemWithTitle:@"Hold still (reduce motion)" action:@selector(toggleReduceMotion:) keyEquivalent:@""];
  self.reduceMotionItem.target=self;
  self.autoPreviewItem=[menu addItemWithTitle:@"Auto-show floating mini preview" action:@selector(toggleAutoPreview:) keyEquivalent:@""];
  self.autoPreviewItem.target=self;
  self.unbrandedItem=[menu addItemWithTitle:@"Unbranded mode (hide branding)" action:@selector(toggleUnbranded:) keyEquivalent:@""];
  self.unbrandedItem.target=self; self.unbrandedItem.state=self.unbrandedEnabled?NSControlStateValueOn:NSControlStateValueOff;
  self.demoModeItem=[menu addItemWithTitle:@"Demo mode (neutral 2nd cursor, human typing & clean screen)" action:@selector(toggleDemoMode:) keyEquivalent:@""];
  self.demoModeItem.target=self; self.demoModeItem.state=self.demoModeEnabled?NSControlStateValueOn:NSControlStateValueOff;
  [menu addItem:NSMenuItem.separatorItem];
  NSMenuItem *show=[menu addItemWithTitle:@"Settings & Permissions…" action:@selector(show:) keyEquivalent:@","]; show.target=self;
  NSMenuItem *quit=[menu addItemWithTitle:@"Quit Computer Use" action:@selector(terminate:) keyEquivalent:@"q"]; quit.target=NSApp;
  menu.delegate=self; self.item.menu=menu; cuControlBuffer=[NSMutableData new];
  [self buildWindow];
  if(cuControlFD>=0) {
    int fd=cuControlFD;
    cuControlOpenSources=2;
    cuControlReader=dispatch_source_create(DISPATCH_SOURCE_TYPE_READ,(uintptr_t)fd,0,dispatch_get_main_queue());
    dispatch_source_set_event_handler(cuControlReader,^{ [self drain]; });
    dispatch_source_set_cancel_handler(cuControlReader,^{ if(--cuControlOpenSources==0) close(fd); });
    dispatch_resume(cuControlReader);
    cuControlWriter=dispatch_source_create(DISPATCH_SOURCE_TYPE_WRITE,(uintptr_t)fd,0,dispatch_get_main_queue());
    dispatch_source_set_event_handler(cuControlWriter,^{ cuFlushControl(); });
    dispatch_source_set_cancel_handler(cuControlWriter,^{ if(--cuControlOpenSources==0) close(fd); });
  }
  self.consent=[[CUConsentPanel new] autorelease];
  self.consent.unbranded=self.unbrandedEnabled;
  self.sessionPill=[[CUSessionPillController new] autorelease];
  if(@available(macOS 14.0, *)) {
    CUContainerPreviewController *cp=[[CUContainerPreviewController new] autorelease];
    __block CUControlPanel *weakSelf=self;
    cp.onStateChange=^{ [weakSelf syncContainerUI]; };
    self.containerPreview=cp;
  }
  cuSendJSON(cuTrustSnapshot());
  cuSendJSON(@{@"command":@"capabilities",@"consent":@1,@"hostTrust":@1});
  cuSend(@"status");
}
- (void)buildWindow {
  self.window=[[[CUControlWindow alloc] initWithContentRect:NSMakeRect(0,0,480,260) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO] autorelease];
  self.window.title=@"Computer Use"; self.window.releasedWhenClosed=NO; self.window.delegate=self;
  self.window.sharingType=self.demoModeEnabled?NSWindowSharingNone:NSWindowSharingReadOnly;
  self.window.collectionBehavior=NSWindowCollectionBehaviorMoveToActiveSpace;
  NSImageView *icon=[NSImageView imageViewWithImage:[self panelHeaderImageForUnbranded:self.unbrandedEnabled]];
  self.headerIconView=icon;
  [icon.widthAnchor constraintEqualToConstant:32].active=YES; [icon.heightAnchor constraintEqualToConstant:32].active=YES;
  NSTextField *byline=cuLabel(@"By Codewhale",12,NSFontWeightRegular); byline.textColor=NSColor.secondaryLabelColor;
  self.bylineLabel=byline;
  byline.hidden=self.unbrandedEnabled;
  NSStackView *headText=cuStack(@[cuLabel(@"Computer Use",20,NSFontWeightSemibold),byline],NSUserInterfaceLayoutOrientationVertical,3);
  headText.detachesHiddenViews=YES;
  NSStackView *head=cuStack(@[icon,headText],NSUserInterfaceLayoutOrientationHorizontal,14);

  NSTextField *access; NSButton *accessButton;
  NSView *ax=[self permissionRow:@"Accessibility" detail:@"Lets your agent read app controls and interact with them." status:&access button:&accessButton action:@selector(openAccessibility:)]; self.accessStatus=access; self.accessButton=accessButton;
  NSTextField *screen; NSButton *screenButton;
  NSView *sc=[self permissionRow:@"Screen Recording" detail:@"Capture the selected app when the task needs an image." status:&screen button:&screenButton action:@selector(openScreen:)]; self.screenStatus=screen; self.screenButton=screenButton;
  self.checkButton=cuButton(@"Run background check",self,@selector(check:));
  self.checkResult=cuLabel(@"Uses a practice window to check background control. Available when no apps are connected.",12,NSFontWeightRegular);
  self.checkResult.textColor=NSColor.secondaryLabelColor;
  self.setupSection=cuStack(@[cuLabel(@"Mac permissions",15,NSFontWeightSemibold),ax,sc],NSUserInterfaceLayoutOrientationVertical,14);
  self.activity=cuLabel(@"Connecting to helper…",15,NSFontWeightSemibold);
  self.targets=cuLabel(self.unbrandedEnabled?@"Ask an agent to work in an app to begin.":@"Ask Codewhale to work in an app to begin.",13,NSFontWeightRegular); self.targets.textColor=NSColor.secondaryLabelColor;
  self.focusButton=cuButton(@"Focus app",self,@selector(focusActiveApp:)); self.focusButton.hidden=YES;
  self.pauseButton=cuButton(@"Pause",self,@selector(pause:)); self.stopButton=cuButton(@"Stop computer use",self,@selector(stop:));
  self.stopButton.hasDestructiveAction=YES;
  self.activityButtons=cuStack(@[self.focusButton,self.pauseButton,self.stopButton],NSUserInterfaceLayoutOrientationHorizontal,8);
  self.activityButtons.detachesHiddenViews=YES;
  self.errorLabel=cuLabel(@"",12,NSFontWeightRegular); self.errorLabel.textColor=NSColor.systemRedColor;
  NSStackView *activity=cuStack(@[self.activity,self.targets,self.activityButtons,self.errorLabel],NSUserInterfaceLayoutOrientationVertical,10);

  self.modePopup=[[[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO] autorelease];
  [self.modePopup addItemsWithTitles:@[@"Background Window (Recommended)",@"Virtual Display (Experimental)",@"Direct (No Container)"]];
  self.modePopup.target=self; self.modePopup.action=@selector(selectContainerModePopup:);
  [self.modePopup.widthAnchor constraintEqualToConstant:258].active=YES;
  NSTextField *modeLbl=cuLabel(@"Background mode",13,NSFontWeightMedium);
  [modeLbl.widthAnchor constraintEqualToConstant:158].active=YES;
  NSStackView *modeRow=cuStack(@[modeLbl,self.modePopup],NSUserInterfaceLayoutOrientationHorizontal,16);
  [modeRow.widthAnchor constraintEqualToConstant:432].active=YES;
  self.modeDetail=cuLabel([self modeDescriptionFor:@"window"],11.5,NSFontWeightRegular); self.modeDetail.textColor=NSColor.secondaryLabelColor;

  self.approvalPopup=[[[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO] autorelease];
  [self.approvalPopup addItemsWithTitles:@[@"Standard · Pause or Stop anytime",@"Strict · Ask with Touch ID per app"]];
  self.approvalPopup.target=self; self.approvalPopup.action=@selector(selectApprovalPopup:);
  [self.approvalPopup.widthAnchor constraintEqualToConstant:258].active=YES;
  NSTextField *approvalLbl=cuLabel(@"Approval mode",13,NSFontWeightMedium);
  [approvalLbl.widthAnchor constraintEqualToConstant:158].active=YES;
  NSStackView *approvalRow=cuStack(@[approvalLbl,self.approvalPopup],NSUserInterfaceLayoutOrientationHorizontal,16);
  [approvalRow.widthAnchor constraintEqualToConstant:432].active=YES;
  self.approvalDetail=cuLabel([self approvalDescriptionFor:@"standard"],11.5,NSFontWeightRegular); self.approvalDetail.textColor=NSColor.secondaryLabelColor;

  self.menuBarLabelCheck=[NSButton checkboxWithTitle:@"Show active app name in the top menu bar" target:self action:@selector(toggleMenuBarLabel:)];
  self.menuBarLabelCheck.state=NSControlStateValueOn;
  self.agentCursorCheck=[NSButton checkboxWithTitle:self.unbrandedEnabled?@"Show animated agent cursor":@"Show animated Codewhale cursor" target:self action:@selector(toggleAgentCursor:)];
  self.agentCursorCheck.state=NSControlStateValueOn;
  self.reduceMotionCheck=[NSButton checkboxWithTitle:@"Hold still (reduce cursor and preview motion)" target:self action:@selector(toggleReduceMotion:)];
  self.autoPreviewCheck=[NSButton checkboxWithTitle:@"Auto-show floating mini preview when active" target:self action:@selector(toggleAutoPreview:)];
  self.unbrandedCheck=[NSButton checkboxWithTitle:@"Unbranded mode (hide branding)" target:self action:@selector(toggleUnbranded:)];
  self.unbrandedCheck.state=self.unbrandedEnabled?NSControlStateValueOn:NSControlStateValueOff;
  self.demoModeCheck=[NSButton checkboxWithTitle:@"Demo mode (neutral 2nd cursor, human typing & clean screen)" target:self action:@selector(toggleDemoMode:)];
  self.demoModeCheck.state=self.demoModeEnabled?NSControlStateValueOn:NSControlStateValueOff;
  self.prefsSection=cuStack(@[cuSeparator(),cuLabel(@"Quick preferences",15,NSFontWeightSemibold),modeRow,self.modeDetail,approvalRow,self.approvalDetail,self.menuBarLabelCheck,self.agentCursorCheck,self.reduceMotionCheck,self.autoPreviewCheck,self.unbrandedCheck,self.demoModeCheck],NSUserInterfaceLayoutOrientationVertical,10);

  self.hostRows=cuStack(@[],NSUserInterfaceLayoutOrientationVertical,12); self.hostRows.translatesAutoresizingMaskIntoConstraints=YES;
  NSScrollView *hostsScroll=[[[NSScrollView alloc] initWithFrame:NSMakeRect(0,0,432,40)] autorelease];
  self.hostsScroll=hostsScroll;
  hostsScroll.translatesAutoresizingMaskIntoConstraints=NO; hostsScroll.hasVerticalScroller=YES; hostsScroll.hasHorizontalScroller=NO; hostsScroll.autohidesScrollers=YES; hostsScroll.drawsBackground=NO;
  hostsScroll.documentView=self.hostRows;
  self.hostsHeight=[hostsScroll.heightAnchor constraintEqualToConstant:40]; self.hostsHeight.active=YES;
  [hostsScroll.widthAnchor constraintEqualToConstant:432].active=YES;
  self.trustError=cuLabel(@"",12,NSFontWeightRegular); self.trustError.textColor=NSColor.systemRedColor;
  NSTextField *trustDetail=cuLabel(@"In Standard mode, your agent starts without asking per app and Pause or Stop ends access immediately. In Strict mode, each app requires Touch ID or your Mac password. Turning a disabled host back on always requires Touch ID or your Mac password.",12,NSFontWeightRegular); trustDetail.textColor=NSColor.secondaryLabelColor;
  self.historyButton=[NSButton checkboxWithTitle:@"Show connections with access turned off" target:self action:@selector(showHistory:)];
  NSStackView *hosts=cuStack(@[cuLabel(@"Trusted hosts",15,NSFontWeightSemibold),trustDetail,hostsScroll,self.historyButton],NSUserInterfaceLayoutOrientationVertical,10);
  NSString *version=[NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"]?:@"";
  NSTextField *versionLabel=cuLabel([@"Version " stringByAppendingString:version],11,NSFontWeightRegular); versionLabel.textColor=NSColor.secondaryLabelColor;
  NSButton *help=cuButton(@"Help",self,@selector(help:));
  self.helpButton=help;
  help.hidden=self.unbrandedEnabled;
  help.enabled=!self.unbrandedEnabled;
  self.updateButton=cuButton(@"Check for updates…",self,@selector(updates:));
  NSStackView *footer=cuStack(@[versionLabel,help,self.updateButton],NSUserInterfaceLayoutOrientationHorizontal,12);
  footer.detachesHiddenViews=YES;
  self.updateStatus=cuLabel(@"",12,NSFontWeightRegular); self.updateStatus.textColor=NSColor.secondaryLabelColor;
  NSStackView *updates=cuStack(@[footer,self.updateStatus],NSUserInterfaceLayoutOrientationVertical,8);
  self.settingsSection=cuStack(@[cuSeparator(),hosts,cuSeparator(),self.checkButton,self.checkResult,updates],NSUserInterfaceLayoutOrientationVertical,14);
  self.settingsSection.hidden=YES;
  self.settingsButton=cuButton(@"Trusted hosts & diagnostics…",self,@selector(settings:));
  NSButton *done=cuButton(@"Done",self,@selector(close:));
  NSStackView *navigation=cuStack(@[self.settingsButton,done],NSUserInterfaceLayoutOrientationHorizontal,8);
  NSStackView *body=cuStack(@[head,activity,self.trustError,self.setupSection,self.prefsSection,self.settingsSection,navigation],NSUserInterfaceLayoutOrientationVertical,18);
  self.body=body;
  body.detachesHiddenViews=YES;
  NSScrollView *scroll=[[[NSScrollView alloc] initWithFrame:self.window.contentView.bounds] autorelease];
  scroll.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable; scroll.borderType=NSNoBorder;
  scroll.drawsBackground=NO; scroll.hasVerticalScroller=YES; scroll.hasHorizontalScroller=NO; scroll.autohidesScrollers=YES; scroll.scrollerStyle=NSScrollerStyleOverlay;
  NSView *document=[[[CUControlDocumentView alloc] initWithFrame:self.window.contentView.bounds] autorelease];
  scroll.documentView=document; self.bodyScroll=scroll; self.bodyDocument=document;
  [self.window.contentView addSubview:scroll]; [document addSubview:body];
  [NSLayoutConstraint activateConstraints:@[[body.topAnchor constraintEqualToAnchor:document.topAnchor constant:24],[body.leadingAnchor constraintEqualToAnchor:document.leadingAnchor constant:24],[body.trailingAnchor constraintEqualToAnchor:document.trailingAnchor constant:-24],[body.bottomAnchor constraintLessThanOrEqualToAnchor:document.bottomAnchor constant:-24]]];
  for(NSView *view in body.arrangedSubviews) [view.widthAnchor constraintEqualToAnchor:body.widthAnchor].active=YES;
  for(NSView *view in @[self.targets,self.checkResult,self.errorLabel,self.updateStatus,trustDetail,self.trustError,self.modeDetail,self.approvalDetail]) [view.widthAnchor constraintEqualToConstant:432].active=YES;
  [self renderHosts];
  [self.window center];
}
- (void)show:(id)sender {
  [self layoutWindow];
  [self.window makeKeyAndOrderFront:nil]; [NSApp activateIgnoringOtherApps:YES];
  if(!self.timer) self.timer=[NSTimer scheduledTimerWithTimeInterval:1.5 target:self selector:@selector(tick:) userInfo:nil repeats:YES];
  [self tick:nil];
}
- (void)settings:(id)sender {
  self.settingsVisible=!self.settingsVisible;
  self.settingsSection.hidden=!self.settingsVisible;
  self.settingsButton.title=self.settingsVisible?@"Hide advanced":@"Trusted hosts & diagnostics…";
  [self tick:nil];
}
- (void)showHistory:(id)sender { self.renderedHosts=nil; [self renderHosts]; [self tick:nil]; }
- (void)close:(id)sender { [self.window close]; }
- (void)windowWillClose:(NSNotification *)notification { [self.timer invalidate]; self.timer=nil; [self.trustAuthContext invalidate]; self.trustAuthContext=nil; [self.approvalAuthContext invalidate]; self.approvalAuthContext=nil; }
- (void)menuWillOpen:(NSMenu *)menu { cuSend(@"status"); }
- (void)openAccessibility:(id)sender {
  [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"]];
}
- (void)openScreen:(id)sender {
  if(!CGPreflightScreenCaptureAccess()) CGRequestScreenCaptureAccess();
  [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"]];
}
- (void)focusActiveApp:(id)sender {
  if(self.activeSessionId.length) cuSendJSON(@{@"command":@"focus_session",@"sessionId":self.activeSessionId});
}
- (void)selectContainerModeTag:(NSInteger)tag {
  NSString *mode=tag==1?@"virtual":tag==2?@"off":@"window";
  [self sendSettingPatch:@{@"containerMode":mode}];
}
- (void)selectContainerModeMenu:(NSMenuItem *)sender { [self selectContainerModeTag:sender.tag]; }
- (void)selectContainerModePopup:(NSPopUpButton *)sender { [self selectContainerModeTag:sender.indexOfSelectedItem]; }
- (void)toggleMenuBarLabel:(id)sender {
  NSDictionary *settings=[self.state[@"settings"] isKindOfClass:NSDictionary.class]?self.state[@"settings"]:@{};
  BOOL cur=settings[@"showMenuBarLabel"]?cuNumberBool(settings[@"showMenuBarLabel"]):YES;
  [self sendSettingPatch:@{@"showMenuBarLabel":@(!cur)}];
}
- (void)toggleAgentCursor:(id)sender {
  NSDictionary *settings=[self.state[@"settings"] isKindOfClass:NSDictionary.class]?self.state[@"settings"]:@{};
  BOOL cur=settings[@"agentCursor"]?cuNumberBool(settings[@"agentCursor"]):YES;
  [self sendSettingPatch:@{@"agentCursor":@(!cur)}];
}
- (void)toggleReduceMotion:(id)sender {
  NSDictionary *settings=[self.state[@"settings"] isKindOfClass:NSDictionary.class]?self.state[@"settings"]:@{};
  BOOL cur=settings[@"reduceMotion"]?cuNumberBool(settings[@"reduceMotion"]):NO;
  [self sendSettingPatch:@{@"reduceMotion":@(!cur)}];
}
- (void)toggleAutoPreview:(id)sender {
  NSDictionary *settings=[self.state[@"settings"] isKindOfClass:NSDictionary.class]?self.state[@"settings"]:@{};
  BOOL cur=settings[@"autoShowPreview"]?cuNumberBool(settings[@"autoShowPreview"]):NO;
  [self sendSettingPatch:@{@"autoShowPreview":@(!cur)}];
}
- (void)toggleUnbranded:(id)sender {
  BOOL cur=self.state?cuStateUnbranded(self.state):self.unbrandedEnabled;
  [self sendSettingPatch:@{@"unbranded":@(!cur)}];
}
- (void)toggleDemoMode:(id)sender {
  BOOL cur=self.state?cuStateDemoMode(self.state):self.demoModeEnabled;
  [self sendSettingPatch:@{@"demoMode":@(!cur)}];
}
- (void)selectApprovalPopup:(NSPopUpButton *)sender {
  NSString *current=[self.state[@"approval"] isKindOfClass:NSString.class]?self.state[@"approval"]:@"standard";
  NSString *wanted=sender.indexOfSelectedItem==1?@"strict":@"standard";
  if([wanted isEqual:current]) return;
  self.trustActionError=nil;
  if([wanted isEqual:@"strict"]) {
    [self renderHosts];
    cuSendJSON(@{@"command":@"set_approval_mode",@"mode":@"strict"});
    return;
  }
  [self.approvalPopup selectItemAtIndex:1];
  if(self.approvalAuthContext) return;
  LAContext *context=[LAContext new];
  self.approvalAuthContext=context;
  context.localizedFallbackTitle=@"Use Password";
  self.renderedState=nil;
  [self renderHosts];
  if(self.state) [self render:self.state];
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:@"switch Computer Use from Strict mode to Standard mode" reply:^(BOOL success,NSError *error) {
    dispatch_async(dispatch_get_main_queue(),^{
      if(self.approvalAuthContext!=context) { [context release]; return; }
      self.approvalAuthContext=nil;
      if(success) {
        self.trustActionError=nil;
        cuSendJSON(@{@"command":@"set_approval_mode",@"mode":@"standard"});
      } else self.trustActionError=@"Approval mode stayed Strict. Switching to Standard requires Touch ID or your Mac password.";
      self.renderedState=nil;
      [self renderHosts];
      if(self.state) [self render:self.state];
      [context release];
    });
  }];
}
- (void)pause:(id)sender { cuSend([self.state[@"mode"] isEqual:@"ready"]?@"pause":@"resume"); }
- (void)toggleContainerPreview:(id)sender {
  if(@available(macOS 14.0, *)) {
    CUContainerPreviewController *cp=(CUContainerPreviewController *)self.containerPreview;
    if(!cp || !cp.isActiveSession) return;
    if(cp.isPanelVisible) [cp hideContainer];
    else [cp showContainer];
    self.containerItem.title=cp.isPanelVisible?@"Hide mini preview":@"Show mini preview";
  }
}
- (void)stop:(id)sender { [self.trustAuthContext invalidate]; self.trustAuthContext=nil; [self.approvalAuthContext invalidate]; self.approvalAuthContext=nil; cuSend(@"stop"); }
- (void)check:(id)sender { self.checkResult.stringValue=@"Checking the practice window…"; cuSend(@"check"); }
- (void)help:(id)sender {
  if(self.unbrandedEnabled) return;
  [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:@"https://github.com/codewhale-hq/codewhale-cu-plugin/blob/main/docs/TROUBLESHOOTING.md"]];
}
- (void)updates:(id)sender {
  if([self.state[@"update"] isKindOfClass:NSDictionary.class] && cuNumberBool(self.state[@"update"][@"available"])) cuSend(@"install_update");
  else cuSend(@"updates");
}
- (void)renderHosts {
  NSDictionary *snapshot=cuTrustSnapshot();
  BOOL showHistory=self.historyButton.state==NSControlStateValueOn;
  NSArray *records=[(cuHostTrustRecords?:@[]) filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSDictionary *record, NSDictionary *bindings) { return showHistory || [record[@"decision"] isEqual:@"allow"]; }]];
  NSDictionary *blocks=[self.state[@"savedBlocks"] isKindOfClass:NSDictionary.class]?self.state[@"savedBlocks"]:@{};
  BOOL hasBlocks=[blocks[@"count"] isKindOfClass:NSNumber.class] && [blocks[@"count"] integerValue]>0;
  NSDictionary *viewState=@{@"savedBlocks":blocks,@"snapshot":snapshot,@"records":records,@"authenticating":@(self.trustAuthContext!=nil),@"actionError":self.trustActionError?:@"",@"connected":@(cuControlFD>=0),@"unbranded":@(self.unbrandedEnabled)};
  if([self.renderedHosts isEqual:viewState]) return;
  BOOL recordsChanged=![self.renderedHosts[@"records"] isEqual:records] || ![self.renderedHosts[@"savedBlocks"] isEqual:blocks];
  self.renderedHosts=viewState;
  for(NSView *row in [[self.hostRows.arrangedSubviews copy] autorelease]) { [self.hostRows removeArrangedSubview:row]; [row removeFromSuperview]; }
  if(hasBlocks) {
    NSMutableArray *names=[NSMutableArray array];
    for(id name in [blocks[@"names"] isKindOfClass:NSArray.class]?blocks[@"names"]:@[]) if([name isKindOfClass:NSString.class]) [names addObject:cuConsentClean(name,80)];
    if([blocks[@"foreground"] isKindOfClass:NSNumber.class] && [blocks[@"foreground"] boolValue]) [names addObject:@"foreground control"];
    NSInteger more=[blocks[@"count"] integerValue]-(NSInteger)names.count;
    NSString *listed=[names componentsJoinedByString:@", "];
    if(more>0) listed=[listed stringByAppendingFormat:@" and %ld more",(long)more];
    NSTextField *title=cuLabel(@"Blocked apps",13,NSFontWeightMedium);
    NSTextField *detail=cuLabel(listed,11,NSFontWeightRegular); detail.textColor=NSColor.secondaryLabelColor;
    detail.toolTip=@"Blocks for connections without their own entry in this list.";
    for(NSView *label in @[title,detail]) [label.widthAnchor constraintEqualToConstant:412].active=YES;
    NSButton *lift=cuButton(@"Remove app blocks…",self,@selector(clearSavedBlocks:)); lift.enabled=self.trustAuthContext==nil && cuControlFD>=0;
    lift.toolTip=@"Remove these blocks after Touch ID or your Mac password.";
    lift.accessibilityLabel=[@"Remove app blocks for " stringByAppendingString:listed];
    [self.hostRows addArrangedSubview:cuStack(@[title,detail,lift],NSUserInterfaceLayoutOrientationVertical,6)];
  }
  if(!records.count) {
    NSTextField *empty=cuLabel([self.state[@"approval"] isEqual:@"strict"]?@"No trusted hosts.\nYour agent will ask the first time it needs to use this Mac.":@"Your agent can use apps you have not excluded. Pause or Stop ends access at any time, and macOS Accessibility and Screen Recording stay yours to grant.",12,NSFontWeightRegular);
    [empty.widthAnchor constraintEqualToConstant:412].active=YES;
    [empty.heightAnchor constraintGreaterThanOrEqualToConstant:36].active=YES;
    [self.hostRows addArrangedSubview:empty];
  }
  for(NSDictionary *record in records) {
    NSString *key=record[@"publicKey"]; BOOL revoked=[record[@"decision"] isEqual:@"revoked"];
    NSString *status=snapshot[@"error"]?@"Access unavailable":revoked?@"Access off":@"Trusted until turned off";
    NSString *detail=[record[@"exclusions"] count]?[NSString stringWithFormat:@"%@ · %lu app exceptions",status,(unsigned long)[record[@"exclusions"] count]]:status;
    NSUInteger matches=0;
    for(NSDictionary *other in records) if([other[@"label"] isEqual:record[@"label"]]) matches++;
    if(matches>1) detail=[detail stringByAppendingFormat:@" · ID %@",[key substringWithRange:NSMakeRange(44,12)]];
    NSTextField *description=cuLabel(detail,11,NSFontWeightRegular); description.textColor=NSColor.secondaryLabelColor; description.toolTip=[@"Connection identity: " stringByAppendingString:key];
    NSString *displayLabel=cuConsentNeutralize(record[@"label"], self.unbrandedEnabled);
    NSStackView *text=cuStack(@[cuLabel(displayLabel,13,NSFontWeightMedium),description],NSUserInterfaceLayoutOrientationVertical,3);
    [text.widthAnchor constraintEqualToConstant:360].active=YES;
    for(NSView *label in text.arrangedSubviews) [label.widthAnchor constraintEqualToAnchor:text.widthAnchor].active=YES;
    NSSwitch *button=[[NSSwitch new] autorelease]; button.target=self; button.action=@selector(toggleHost:);
    button.identifier=key; button.state=revoked?NSControlStateValueOff:NSControlStateValueOn;
    button.enabled=!snapshot[@"error"] && (self.trustAuthContext==nil || !revoked) && cuControlFD>=0;
    button.accessibilityLabel=[NSString stringWithFormat:@"Allow %@ to use this Mac",displayLabel];
    button.toolTip=revoked?@"Turn on access with Touch ID or your Mac password.":@"Turn off this host’s access immediately.";
    NSStackView *row=cuStack(@[text,button],NSUserInterfaceLayoutOrientationHorizontal,8); [row.widthAnchor constraintEqualToConstant:412].active=YES;
    if(!revoked && [record[@"exclusions"] count]) {
      NSButton *all=cuButton(@"Remove app restrictions…",self,@selector(allowHost:)); all.identifier=key; all.tag=1; all.enabled=self.trustAuthContext==nil && !snapshot[@"error"] && cuControlFD>=0;
      all.toolTip=@"Remove this host’s saved app and foreground exclusions after Touch ID or your Mac password.";
      all.accessibilityLabel=[NSString stringWithFormat:@"Allow all apps for %@, key %@, removing app and foreground exclusions",displayLabel,[key substringWithRange:NSMakeRange(44,12)]];
      [self.hostRows addArrangedSubview:cuStack(@[row,all],NSUserInterfaceLayoutOrientationVertical,6)];
    } else [self.hostRows addArrangedSubview:row];
  }
  self.trustError.stringValue=snapshot[@"error"]?:self.trustActionError?:@""; self.trustError.hidden=self.trustError.stringValue.length==0;
  [self.hostRows layoutSubtreeIfNeeded];
  CGFloat height=MAX(24,self.hostRows.fittingSize.height);
  self.hostRows.frame=NSMakeRect(0,0,412,height); self.hostsHeight.constant=MIN(180,height);
  if(recordsChanged) {
    [self.hostsScroll.contentView scrollToPoint:NSMakePoint(0,MAX(0,height-self.hostsHeight.constant))];
    [self.hostsScroll reflectScrolledClipView:self.hostsScroll.contentView];
  }
}
- (void)toggleHost:(NSSwitch *)sender {
  BOOL enabling=sender.state==NSControlStateValueOn;
  sender.state=enabling?NSControlStateValueOff:NSControlStateValueOn;
  if(enabling) [self allowHost:sender]; else [self revokeHost:sender];
}
- (void)revokeHost:(NSControl *)sender {
  [self.trustAuthContext invalidate]; self.trustAuthContext=nil; self.trustActionError=nil;
  if(cuHostTrustPublicKey(sender.identifier)) {
    cuSendJSON(@{@"command":@"revoke_host",@"publicKey":sender.identifier});
    if(cuControlFD>=0 && cuControlOutput.length) shutdown(cuControlFD,SHUT_RDWR);
  }
  cuRevokeHost(sender.identifier); cuSendJSON(cuTrustSnapshot()); cuSend(@"status"); [self renderHosts];
}
- (void)allowHost:(NSControl *)sender {
  if(self.trustAuthContext) return;
  BOOL clearExclusions=sender.tag==1;
  NSDictionary *selected=nil;
  for(NSDictionary *record in cuHostTrustRecords) if([record[@"publicKey"] isEqual:sender.identifier] && (clearExclusions?([record[@"decision"] isEqual:@"allow"] && [record[@"exclusions"] count]>0):[record[@"decision"] isEqual:@"revoked"])) { selected=record; break; }
  if(!selected) return;
  self.trustActionError=nil;
  NSDictionary *host=[@{@"publicKey":selected[@"publicKey"],@"label":selected[@"label"],@"persistent":@YES} retain];
  LAContext *context=[LAContext new]; self.trustAuthContext=context; context.localizedFallbackTitle=@"Use Password";
  [self renderHosts];
  NSString *reason=clearExclusions?@"remove this host’s saved app and foreground exclusions, allowing it to operate any app until you revoke trust":@"trust this Computer Use host until you revoke it";
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL success,NSError *error) {
    dispatch_async(dispatch_get_main_queue(),^{
      if(self.trustAuthContext!=context) { [host release]; [context release]; return; }
      self.trustAuthContext=nil;
      if(success) { if(clearExclusions) cuClearHostExclusions(host[@"publicKey"]); else cuTrustHost(host); cuSendJSON(cuTrustSnapshot()); cuSend(@"status"); }
      else self.trustActionError=@"Nothing was approved. Changing host access requires Touch ID or your Mac password.";
      [self renderHosts]; [host release]; [context release];
    });
  }];
}
- (void)clearSavedBlocks:(id)sender {
  if(self.trustAuthContext) return;
  self.trustActionError=nil;
  LAContext *context=[LAContext new]; self.trustAuthContext=context; context.localizedFallbackTitle=@"Use Password";
  [self renderHosts];
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:@"remove the app blocks, allowing connected agents to operate those apps" reply:^(BOOL success,NSError *error) {
    dispatch_async(dispatch_get_main_queue(),^{
      if(self.trustAuthContext!=context) { [context release]; return; }
      self.trustAuthContext=nil;
      if(success) { cuSend(@"clear_saved_blocks"); cuSend(@"status"); }
      else self.trustActionError=@"Nothing was removed. Lifting a block requires Touch ID or your Mac password.";
      [self renderHosts]; [context release];
    });
  }];
}
- (void)syncContainerUI {
  if(self.demoModeEnabled) {
    if(@available(macOS 14.0, *)) [(CUContainerPreviewController *)self.containerPreview invalidate];
    self.containerItem.enabled=NO;
    self.containerItem.title=@"Show mini preview";
    [self.sessionPill invalidate];
    return;
  }
  BOOL suppressPill=NO;
  if(@available(macOS 14.0, *)) {
    CUContainerPreviewController *cp=(CUContainerPreviewController *)self.containerPreview;
    suppressPill=cp!=nil && ([cp isHandlingSession] || cp.isActiveSession);
    self.containerItem.enabled=cp!=nil && cp.isActiveSession;
    self.containerItem.title=(cp!=nil && cp.isPanelVisible)?@"Hide mini preview":@"Show mini preview";
  }
  if(suppressPill) [self.sessionPill invalidate];
  else if(self.state) [self.sessionPill updateWithState:self.state controlTarget:self];
}
- (void)layoutWindow {
  [self.bodyDocument layoutSubtreeIfNeeded];
  CGFloat height=MAX(240,self.body.fittingSize.height+48);
  NSScreen *screen=cuPhysicalScreen(self.window.screen,0);
  NSRect visible=screen?screen.visibleFrame:NSZeroRect;
  CGFloat chrome=NSHeight([self.window frameRectForContentRect:NSMakeRect(0,0,480,height)])-height;
  CGFloat windowHeight=screen?MIN(height,MAX(1,NSHeight(visible)-chrome)):height;
  if(fabs(windowHeight-self.window.contentView.bounds.size.height)>1) [self.window setContentSize:NSMakeSize(480,windowHeight)];
  [self.bodyDocument setFrameSize:NSMakeSize(480,MAX(height,self.bodyScroll.contentSize.height))];
  if(screen) {
    NSRect frame=self.window.frame;
    NSPoint origin=NSMakePoint(MAX(NSMinX(visible),MIN(NSMinX(frame),NSMaxX(visible)-NSWidth(frame))),MAX(NSMinY(visible),MIN(NSMinY(frame),NSMaxY(visible)-NSHeight(frame))));
    if(!NSEqualPoints(origin,frame.origin)) [self.window setFrameOrigin:origin];
  }
}
- (void)render:(NSDictionary *)state {
  self.state=state;
  BOOL nextDemoMode=cuStateDemoMode(state);
  BOOL demoChanged=(self.demoModeEnabled!=nextDemoMode);
  self.demoModeEnabled=nextDemoMode;
  if(self.window) self.window.sharingType=nextDemoMode?NSWindowSharingNone:NSWindowSharingReadOnly;
  BOOL nextUnbranded=cuStateUnbranded(state);
  self.consent.unbranded=nextUnbranded;
  [self.consent handle:state[@"consent"]];
  if(nextDemoMode) {
    if(@available(macOS 14.0, *)) [(CUContainerPreviewController *)self.containerPreview invalidate];
    self.containerItem.enabled=NO;
    self.containerItem.title=@"Show mini preview";
    [self.sessionPill invalidate];
  } else {
    BOOL suppressPill=NO;
    if(@available(macOS 14.0, *)) {
      CUContainerPreviewController *cp=(CUContainerPreviewController *)self.containerPreview;
      BOOL handling=[cp updateWithState:state];
      suppressPill=handling || (cp!=nil && cp.isActiveSession);
      self.containerItem.enabled=cp!=nil && cp.isActiveSession;
      self.containerItem.title=(cp!=nil && cp.isPanelVisible)?@"Hide mini preview":@"Show mini preview";
    }
    if(suppressPill) [self.sessionPill invalidate];
    else [self.sessionPill updateWithState:state controlTarget:self];
  }
  NSDictionary *earlySettings=[state[@"settings"] isKindOfClass:NSDictionary.class]?state[@"settings"]:@{};
  BOOL earlyAgentCursor=earlySettings[@"agentCursor"]?cuNumberBool(earlySettings[@"agentCursor"]):YES;
  self.agentCursorEnabled=earlyAgentCursor || nextDemoMode;
  if(demoChanged && self.onDemoModeChange) {
    self.onDemoModeChange(nextDemoMode);
  }
  [self renderHosts];
  BOOL ax=AXIsProcessTrusted(), sc=CGPreflightScreenCaptureAccess();
  NSDictionary *uiKey=@{@"state":state?:@{},@"ax":@(ax),@"sc":@(sc),@"visible":@(self.window.isVisible),@"approvalAuth":@(self.approvalAuthContext!=nil)};
  if([self.renderedState isEqual:uiKey]) return;
  self.renderedState=uiKey;
  NSString *mode=[state[@"mode"] isKindOfClass:NSString.class]?state[@"mode"]:@"stopped"; BOOL ready=[mode isEqual:@"ready"], pending=cuNumberBool(state[@"cleanupPending"]);
  NSString *approval=[state[@"approval"] isKindOfClass:NSString.class]?state[@"approval"]:@"standard";
  NSDictionary *settings=[state[@"settings"] isKindOfClass:NSDictionary.class]?state[@"settings"]:@{};
  NSString *cmode=[settings[@"containerMode"] isKindOfClass:NSString.class]?settings[@"containerMode"]:@"window";
  BOOL showMenuBarLabel=settings[@"showMenuBarLabel"]?cuNumberBool(settings[@"showMenuBarLabel"]):YES;
  BOOL agentCursor=settings[@"agentCursor"]?cuNumberBool(settings[@"agentCursor"]):YES;
  BOOL reduceMotion=settings[@"reduceMotion"]?cuNumberBool(settings[@"reduceMotion"]):NO;
  BOOL autoShowPreview=settings[@"autoShowPreview"]?cuNumberBool(settings[@"autoShowPreview"]):NO;
  BOOL unbranded=cuStateUnbranded(state);
  BOOL brandingChanged=(self.unbrandedEnabled!=unbranded);
  BOOL demoMode=cuStateDemoMode(state);
  self.agentCursorEnabled=agentCursor || demoMode;
  self.reduceMotionEnabled=reduceMotion;
  self.demoModeEnabled=demoMode;
  if(brandingChanged) {
    [self applyBranding:unbranded];
    [self renderHosts];
  }
  self.modeWindowItem.state=[cmode isEqual:@"window"]?NSControlStateValueOn:NSControlStateValueOff;
  self.modeVirtualItem.state=[cmode isEqual:@"virtual"]?NSControlStateValueOn:NSControlStateValueOff;
  self.modeOffItem.state=[cmode isEqual:@"off"]?NSControlStateValueOn:NSControlStateValueOff;
  self.menuBarLabelItem.state=showMenuBarLabel?NSControlStateValueOn:NSControlStateValueOff;
  self.agentCursorItem.state=agentCursor?NSControlStateValueOn:NSControlStateValueOff;
  self.reduceMotionItem.state=reduceMotion?NSControlStateValueOn:NSControlStateValueOff;
  self.autoPreviewItem.state=autoShowPreview?NSControlStateValueOn:NSControlStateValueOff;
  self.unbrandedItem.state=unbranded?NSControlStateValueOn:NSControlStateValueOff;
  self.demoModeItem.state=demoMode?NSControlStateValueOn:NSControlStateValueOff;
  NSInteger modeIdx=[cmode isEqual:@"virtual"]?1:[cmode isEqual:@"off"]?2:0;
  [self.modePopup selectItemAtIndex:modeIdx];
  self.modePopup.enabled=cuControlFD>=0;
  self.modeDetail.stringValue=[self modeDescriptionFor:cmode];
  [self.approvalPopup selectItemAtIndex:[approval isEqual:@"strict"]?1:0];
  self.approvalPopup.enabled=cuControlFD>=0 && self.approvalAuthContext==nil;
  self.approvalDetail.stringValue=[self approvalDescriptionFor:approval];
  self.menuBarLabelCheck.state=showMenuBarLabel?NSControlStateValueOn:NSControlStateValueOff;
  self.agentCursorCheck.state=agentCursor?NSControlStateValueOn:NSControlStateValueOff;
  self.reduceMotionCheck.state=reduceMotion?NSControlStateValueOn:NSControlStateValueOff;
  self.autoPreviewCheck.state=autoShowPreview?NSControlStateValueOn:NSControlStateValueOff;
  self.unbrandedCheck.state=unbranded?NSControlStateValueOn:NSControlStateValueOff;
  self.demoModeCheck.state=demoMode?NSControlStateValueOn:NSControlStateValueOff;
  self.menuBarLabelCheck.enabled=cuControlFD>=0;
  self.agentCursorCheck.enabled=cuControlFD>=0;
  self.reduceMotionCheck.enabled=cuControlFD>=0;
  self.autoPreviewCheck.enabled=cuControlFD>=0;
  self.unbrandedCheck.enabled=cuControlFD>=0;
  self.demoModeCheck.enabled=cuControlFD>=0;
  NSArray *sessions=[state[@"sessions"] isKindOfClass:NSArray.class]?state[@"sessions"]:@[];
  BOOL foreground=NO, running=NO, anyControl=NO, primaryObservedOnly=NO; NSMutableArray *lines=[NSMutableArray array];
  NSString *primaryAppName=nil, *primarySessionId=nil, *primaryModeLabel=nil;
  NSInteger bestScore=-1;
  for(NSDictionary *session in sessions) {
    if(![session isKindOfClass:NSDictionary.class]) continue;
    NSDictionary *target=[session[@"target"] isKindOfClass:NSDictionary.class]?session[@"target"]:nil;
    BOOL shared=[session[@"mode"] isEqual:@"foreground"]; foreground|=shared;
    BOOL obsOnly=[session[@"mode"] isEqual:@"observing"] || cuNumberBool(target[@"observedOnly"]);
    if(!obsOnly) anyControl=YES;
    BOOL sessRunning=[session[@"action"] isKindOfClass:NSString.class]; running|=sessRunning;
    BOOL parked=cuNumberBool(target[@"parked"]);
    NSString *targetName=[target[@"name"] isKindOfClass:NSString.class]?target[@"name"]:@"Application";
    NSString *modeLabel=obsOnly?@"Observing":shared?@"Foreground":parked?@"Virtual container":@"Background";
    if(lines.count<4) [lines addObject:[NSString stringWithFormat:@"%@ · %@",targetName,modeLabel]];
    NSString *sid=[session[@"sessionId"] isKindOfClass:NSString.class]?session[@"sessionId"]:nil;
    if(sid.length && target!=nil) {
      NSInteger score=(obsOnly?0:8)+(sessRunning?4:0)+(parked?2:0)+(shared?1:0);
      if(score>bestScore) {
        bestScore=score;
        primarySessionId=sid;
        primaryAppName=targetName;
        primaryModeLabel=modeLabel;
        primaryObservedOnly=obsOnly;
      }
    }
  }
  if(sessions.count>4) [lines addObject:[NSString stringWithFormat:@"And %lu more sessions",(unsigned long)sessions.count-4]];
  self.activeSessionId=primaryObservedOnly?nil:primarySessionId;
  BOOL hasFocusTarget=!primaryObservedOnly && primarySessionId.length>0 && ready && !pending;
  NSString *focusTitle=primaryAppName.length?[NSString stringWithFormat:@"Focus %@",[self shortMenuLabel:primaryAppName limit:22]]:@"Focus active app";
  self.focusAppItem.title=focusTitle;
  self.focusAppItem.hidden=!hasFocusTarget;
  self.focusAppItem.enabled=hasFocusTarget;
  self.focusButton.title=focusTitle;
  self.focusButton.hidden=!hasFocusTarget;
  self.focusButton.enabled=hasFocusTarget;
  BOOL observingOnly=sessions.count>0 && !anyControl;
  BOOL setupRequired=!ax || !sc, waiting=[state[@"consent"] isKindOfClass:NSDictionary.class];
  self.activity.stringValue=setupRequired?@"Finish setting up this Mac":pending?@"Stopping computer use…":!ready?([mode isEqual:@"paused"]?@"Computer use is paused":@"Computer use is stopped"):waiting?@"Waiting for your approval":observingOnly?@"Observing your screen":running?@"Working in your apps":sessions.count?@"Connected to your apps":@"Ready";
  self.targets.stringValue=setupRequired?@"Allow the missing Mac permissions below, then return to your task.":waiting?@"Review the Computer Use request. Only allow it if you asked your agent to do this.":lines.count?[lines componentsJoinedByString:@"\n"]:!ready?@"Your agent cannot use this Mac. Resume when you are ready.":@"Ask your agent to work in an app. You can modify mode or stop computer use from the menu bar.";
  self.targets.textColor=foreground?NSColor.systemOrangeColor:NSColor.secondaryLabelColor;
  NSString *modeSummary=demoMode?@"Demo mode":([cmode isEqual:@"virtual"]?@"Virtual container":([cmode isEqual:@"off"]?@"Direct":@"Background window"));
  if(setupRequired) self.statusHeaderItem.title=@"Permissions required";
  else if(pending) self.statusHeaderItem.title=@"Stopping computer use…";
  else if(!ready) self.statusHeaderItem.title=[mode isEqual:@"paused"]?@"Paused":@"Stopped";
  else if(waiting) self.statusHeaderItem.title=@"Approval needed";
  else if(observingOnly && primaryAppName.length) self.statusHeaderItem.title=[NSString stringWithFormat:@"Observing %@",[self shortMenuLabel:primaryAppName limit:18]];
  else if(primaryAppName.length) self.statusHeaderItem.title=[NSString stringWithFormat:@"%@ %@ · %@",running?@"Working in":@"Connected to",[self shortMenuLabel:primaryAppName limit:18],primaryModeLabel?:@"Background"];
  else self.statusHeaderItem.title=[NSString stringWithFormat:@"Ready · %@",modeSummary];
  [self updateStatusBarWithMode:mode ready:ready pending:pending setupRequired:setupRequired waiting:waiting running:running foreground:foreground observing:observingOnly activeAppName:primaryAppName sessionCount:sessions.count showLabel:showMenuBarLabel];
  NSString *pauseTitle=ready?@"Pause":@"Resume computer use";
  self.pauseButton.title=pauseTitle; self.pauseItem.title=pauseTitle;
  self.activityButtons.hidden=ready && sessions.count==0 && !pending && !waiting;
  self.pauseButton.enabled=!pending; self.pauseItem.enabled=!pending && (!ready || sessions.count>0 || waiting);
  self.stopButton.enabled=![mode isEqual:@"stopped"] && !pending && (sessions.count>0 || waiting); self.stopItem.enabled=self.stopButton.enabled;
  self.item.button.toolTip=[NSString stringWithFormat:@"%@ — %@",unbranded?@"Computer Use":@"Codewhale Computer Use",self.statusHeaderItem.title];
  BOOL checking=cuNumberBool(state[@"checking"]);
  self.checkButton.title=checking?@"Checking…":@"Run background check";
  self.checkButton.enabled=ax && sc && ready && !checking && !pending && !waiting && sessions.count==0;
  if([state[@"backgroundCheck"] isKindOfClass:NSDictionary.class]) {
    id msg=state[@"backgroundCheck"][@"message"];
    self.checkResult.stringValue=[msg isKindOfClass:NSString.class]?msg:@"Check finished.";
  }
  self.errorLabel.stringValue=[state[@"error"] isKindOfClass:NSString.class]?state[@"error"]:@"";
  self.errorLabel.hidden=self.errorLabel.stringValue.length==0;
  if(pending && self.errorLabel.stringValue.length) {
    self.activity.stringValue=@"Computer input is blocked";
    self.errorLabel.stringValue=[self.errorLabel.stringValue stringByAppendingString:@" Quit and reopen Computer Use after checking permissions."];
  }
  self.updateStatus.stringValue=@"";
  if([state[@"update"] isKindOfClass:NSDictionary.class]) {
    id msg=state[@"update"][@"message"];
    id ver=state[@"update"][@"version"];
    self.updateStatus.stringValue=[msg isKindOfClass:NSString.class]?msg:@"";
    self.updateButton.enabled=!cuNumberBool(state[@"update"][@"busy"]);
    self.updateButton.title=cuNumberBool(state[@"update"][@"available"])?[NSString stringWithFormat:@"Install %@…",[ver isKindOfClass:NSString.class]?ver:@""]:@"Check for updates…";
  }
  self.updateStatus.hidden=self.updateStatus.stringValue.length==0;
  if(self.window.isVisible) [self layoutWindow];
}
- (void)tick:(NSTimer *)timer {
  BOOL ax=AXIsProcessTrusted(), sc=CGPreflightScreenCaptureAccess();
  BOOL hideSetup=ax && sc && !self.settingsVisible;
  if(self.setupSection.hidden!=hideSetup) self.setupSection.hidden=hideSetup;
  NSString *axText=ax?@"Granted · read controls and send input":@"Required to read controls and send input";
  if(![self.accessStatus.stringValue isEqualToString:axText]) self.accessStatus.stringValue=axText;
  NSString *scText=sc?@"Granted · capture app windows":(cuScreenRecordingApp()?[NSString stringWithFormat:@"Required for screenshots. Turn on %@ in Settings: Computer Use runs inside it.",cuScreenRecordingApp()]:@"Required for screenshots. If missing in Settings, add Computer Use with +.");
  if(![self.screenStatus.stringValue isEqualToString:scText]) self.screenStatus.stringValue=scText;
  NSString *axBtn=ax?@"Settings…":@"Allow…", *scBtn=sc?@"Settings…":@"Allow…";
  if(![self.accessButton.title isEqualToString:axBtn]) self.accessButton.title=axBtn;
  if(![self.screenButton.title isEqualToString:scBtn]) self.screenButton.title=scBtn;
  cuSend(@"status");
}
- (void)drain {
  if(cuControlFD<0) return;
  char bytes[4096]; ssize_t count;
  while((count=read(cuControlFD,bytes,sizeof bytes))>0) [cuControlBuffer appendBytes:bytes length:(NSUInteger)count];
  if(count==0 || (count<0 && errno!=EAGAIN && errno!=EWOULDBLOCK && errno!=EINTR)) {
    cuControlFD=-1;
    if(cuControlWriter) {
      if(cuControlWriterSuspended) { cuControlWriterSuspended=NO; dispatch_resume(cuControlWriter); }
      dispatch_source_cancel(cuControlWriter);
      dispatch_release(cuControlWriter);
      cuControlWriter=NULL;
    }
    if(cuControlReader) {
      dispatch_source_cancel(cuControlReader);
      dispatch_release(cuControlReader);
      cuControlReader=NULL;
    }
    [self.trustAuthContext invalidate]; self.trustAuthContext=nil;
    [self.approvalAuthContext invalidate]; self.approvalAuthContext=nil;
    [self.consent withdraw];
    [self.sessionPill invalidate];
    if(@available(macOS 14.0, *)) [(CUContainerPreviewController *)self.containerPreview invalidate];
    self.containerItem.enabled=NO;
    self.focusAppItem.hidden=YES; self.focusAppItem.enabled=NO;
    self.focusButton.hidden=YES; self.focusButton.enabled=NO;
    self.activeSessionId=nil;
    self.statusHeaderItem.title=@"Helper disconnected";
    [self updateStatusBarWithMode:@"stopped" ready:NO pending:NO setupRequired:NO waiting:NO running:NO foreground:NO observing:NO activeAppName:nil sessionCount:0 showLabel:YES];
    self.activity.stringValue=@"Helper disconnected";
    self.targets.stringValue=@"Quit and reopen Computer Use to reconnect.";
    self.pauseButton.enabled=NO; self.stopButton.enabled=NO; self.checkButton.enabled=NO;
    self.pauseItem.enabled=NO; self.stopItem.enabled=NO; self.updateButton.enabled=NO;
    self.modePopup.enabled=NO; self.approvalPopup.enabled=NO;
    self.modeWindowItem.enabled=NO; self.modeVirtualItem.enabled=NO; self.modeOffItem.enabled=NO;
    self.menuBarLabelItem.enabled=NO; self.agentCursorItem.enabled=NO;
    self.reduceMotionItem.enabled=NO; self.autoPreviewItem.enabled=NO; self.unbrandedItem.enabled=NO; self.demoModeItem.enabled=NO;
    self.menuBarLabelCheck.enabled=NO; self.agentCursorCheck.enabled=NO;
    self.reduceMotionCheck.enabled=NO; self.autoPreviewCheck.enabled=NO; self.unbrandedCheck.enabled=NO; self.demoModeCheck.enabled=NO;
    self.renderedState=nil;
    [self renderHosts];
    return;
  }
  if(cuControlBuffer.length>262144) { [cuControlBuffer setLength:0]; shutdown(cuControlFD,SHUT_RDWR); return; }
  while(YES) {
    const char *start=cuControlBuffer.bytes; const char *end=memchr(start,'\n',cuControlBuffer.length); if(!end) break;
    NSUInteger length=(NSUInteger)(end-start); NSData *line=[NSData dataWithBytes:start length:length];
    if(length>=65536) { [cuControlBuffer setLength:0]; shutdown(cuControlFD,SHUT_RDWR); return; }
    [cuControlBuffer replaceBytesInRange:NSMakeRange(0,length+1) withBytes:NULL length:0];
    NSDictionary *state=[NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
    if([state isKindOfClass:NSDictionary.class]) {
      if(state[@"host_exclusion"]) {
        id exclusion=state[@"host_exclusion"];
        if([exclusion isKindOfClass:NSDictionary.class]) cuHostExclusions(exclusion[@"publicKey"],exclusion[@"keys"]);
        else cuHostTrustFail(@"Computer Use refused invalid excluded apps.",errSecSuccess);
        cuSendJSON(cuTrustSnapshot()); cuSend(@"status"); [self renderHosts];
      } else [self render:state];
    }
  }
}
- (void)dealloc {
  [_timer invalidate]; [_timer release];
  [_trustAuthContext invalidate]; [_trustAuthContext release];
  [_approvalAuthContext invalidate]; [_approvalAuthContext release];
  [_consent release]; [_sessionPill release]; [_containerPreview release];
  [_item release]; [_window release]; [_bodyScroll release]; [_bodyDocument release]; [_body release];
  [_accessStatus release]; [_screenStatus release]; [_activity release]; [_targets release];
  [_checkResult release]; [_errorLabel release]; [_updateStatus release]; [_trustError release];
  [_hostRows release]; [_hostsScroll release]; [_hostsHeight release]; [_renderedHosts release];
  [_trustActionError release]; [_accessButton release]; [_screenButton release]; [_checkButton release];
  [_focusButton release]; [_pauseButton release]; [_stopButton release]; [_updateButton release];
  [_statusHeaderItem release]; [_focusAppItem release]; [_previewItem release]; [_containerItem release];
  [_pauseItem release]; [_stopItem release]; [_modeWindowItem release]; [_modeVirtualItem release];
  [_modeOffItem release]; [_menuBarLabelItem release]; [_agentCursorItem release];
  [_reduceMotionItem release]; [_autoPreviewItem release]; [_unbrandedItem release]; [_demoModeItem release]; [_modePopup release]; [_modeDetail release];
  [_approvalPopup release]; [_approvalDetail release]; [_menuBarLabelCheck release];
  [_agentCursorCheck release]; [_reduceMotionCheck release]; [_autoPreviewCheck release]; [_unbrandedCheck release]; [_demoModeCheck release];
  [_headerIconView release]; [_bylineLabel release]; [_helpButton release]; [_onBrandingChange release]; [_onDemoModeChange release];
  [_activeSessionId release]; [_state release]; [_renderedState release];
  [_setupSection release]; [_prefsSection release]; [_settingsSection release];
  [_activityButtons release]; [_settingsButton release]; [_historyButton release];
  [super dealloc];
}
@end
