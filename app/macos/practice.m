// An owned, disposable AppKit surface for the setup check. No user files,
// clipboard, activation or shared-pointer writes. stdout is its own oracle.
#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>

static BOOL cuPracticeUnbranded(void) {
  NSString *env=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_UNBRANDED"];
  if(env.length) {
    NSString *lower=[[env stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) return NO;
  }
  NSString *demoEnv=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_DEMO_MODE"];
  BOOL demoExplicitOff=NO;
  if(demoEnv.length) {
    NSString *lower=[[demoEnv stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([lower isEqualToString:@"1"] || [lower isEqualToString:@"true"]) return YES;
    if([lower isEqualToString:@"0"] || [lower isEqualToString:@"false"]) demoExplicitOff=YES;
  }
  NSString *dir=NSProcessInfo.processInfo.environment[@"CODEWHALE_CU_STATE_DIR"];
  if(!dir.length) dir=[NSHomeDirectory() stringByAppendingPathComponent:@".codewhale-cu"];
  NSData *data=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"settings.json"]];
  if(!data) return NO;
  NSDictionary *parsed=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if(![parsed isKindOfClass:NSDictionary.class]) return NO;
  return ([parsed[@"unbranded"] isKindOfClass:NSNumber.class] && [parsed[@"unbranded"] boolValue])
    || (!demoExplicitOff && [parsed[@"demoMode"] isKindOfClass:NSNumber.class] && [parsed[@"demoMode"] boolValue]);
}

@interface CUPractice : NSObject <NSApplicationDelegate>
@property NSWindow *window;
@property NSTextField *entry;
@property NSTextField *result;
@property CGPoint initialPointer;
@property pid_t initialForeground;
@property NSUInteger samples;
@property NSUInteger pointerChanges;
@property NSUInteger foregroundChanges;
@end
@implementation CUPractice
- (void)emit:(NSString *)event {
  NSDictionary *data=@{@"event":event,@"value":self.result.stringValue?:@"",@"samples":@(self.samples),@"pointerChanges":@(self.pointerChanges),@"foregroundChanges":@(self.foregroundChanges)};
  NSData *json=[NSJSONSerialization dataWithJSONObject:data options:0 error:nil];
  fwrite(json.bytes,1,json.length,stdout); fputc('\n',stdout); fflush(stdout);
}
- (void)sample:(NSTimer *)timer {
  CGEventRef event=CGEventCreate(NULL); CGPoint point=CGEventGetLocation(event); CFRelease(event);
  if(!CGPointEqualToPoint(point,self.initialPointer)) self.pointerChanges++;
  if(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier!=self.initialForeground) self.foregroundChanges++;
  self.samples++;
  if(self.samples%10==0) [self emit:@"sample"];
}
- (void)apply:(id)sender {
  self.result.stringValue=self.entry.stringValue;
  [self emit:@"applied"];
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
  BOOL unbranded=cuPracticeUnbranded();
  self.window=[[NSWindow alloc] initWithContentRect:NSMakeRect(120,120,460,240) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
  self.window.title=unbranded?@"Practice window":@"Codewhale practice window";
  NSView *view=self.window.contentView;
  NSTextField *title=[NSTextField labelWithString:@"A small background check"];
  title.font=[NSFont systemFontOfSize:20 weight:NSFontWeightSemibold]; title.frame=NSMakeRect(24,175,410,32); [view addSubview:title];
  NSTextField *hint=[NSTextField wrappingLabelWithString:unbranded?@"Computer Use will enter a short phrase and press Apply here.":@"Codewhale will enter a short phrase and press Apply here."];
  hint.frame=NSMakeRect(24,130,410,40); hint.textColor=NSColor.secondaryLabelColor; [view addSubview:hint];
  self.entry=[[NSTextField alloc] initWithFrame:NSMakeRect(24,88,300,28)];
  self.entry.accessibilityLabel=@"Practice text"; [view addSubview:self.entry];
  NSButton *button=[NSButton buttonWithTitle:@"Apply" target:self action:@selector(apply:)];
  button.bezelStyle=NSBezelStyleRounded; button.frame=NSMakeRect(336,85,100,32); [view addSubview:button];
  self.result=[NSTextField labelWithString:unbranded?@"Waiting for check":@"Waiting for Codewhale"];
  self.result.frame=NSMakeRect(24,35,412,30); self.result.accessibilityLabel=@"Observed result"; [view addSubview:self.result];
  // Order behind the person's current work, without making a key window.
  [self.window orderBack:nil];
  CGEventRef event=CGEventCreate(NULL); self.initialPointer=CGEventGetLocation(event); CFRelease(event);
  self.initialForeground=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  [NSTimer scheduledTimerWithTimeInterval:0.01 target:self selector:@selector(sample:) userInfo:nil repeats:YES];
  [self emit:@"ready"];
}
@end
int main(void) { @autoreleasepool {
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
  CUPractice *delegate=[CUPractice new]; NSApp.delegate=delegate; [NSApp run];
} return 0; }
