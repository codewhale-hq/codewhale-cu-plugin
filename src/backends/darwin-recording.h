// ScreenCaptureKit capture has no selection UI or desktop dimming overlay.
// Runs inside the signed accessibility helper until SIGINT or duration expiry.
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <AVFoundation/AVFoundation.h>
#include <signal.h>
#include <poll.h>
#include <unistd.h>

static volatile sig_atomic_t cuStopRecording = 0;
static BOOL cuRecordingOwnerPipe = NO;
static void cuRecordingSignal(int sig) { cuStopRecording = 1; }
static BOOL cuRecordingOwnerClosed(void) {
  if(!cuRecordingOwnerPipe) return NO;
  struct pollfd fd={STDIN_FILENO,POLLHUP,0};
  return poll(&fd,1,0)>0 && (fd.revents&POLLHUP);
}

@interface CURecorder : NSObject <SCStreamOutput, SCStreamDelegate>
@property AVAssetWriter *writer;
@property AVAssetWriterInput *input;
@property NSError *failure;
@property BOOL started;
@property BOOL ended;
@property CMTime last;
@end
static void cuFinishRecording(CURecorder *rec, CMTime end) {
  if(CMTIME_IS_VALID(rec.last) && CMTimeCompare(end,rec.last)<0) end=rec.last;
  [rec.writer endSessionAtSourceTime:end];
  [rec.input markAsFinished];
}
@implementation CURecorder
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  self.failure=error; self.ended=YES; cuStopRecording=1;
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
  if(type!=SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sample)) return;
  NSArray *attachments=(__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample,NO);
  if(!attachments.count || [attachments[0][SCStreamFrameInfoStatus] integerValue]!=SCFrameStatusComplete) return;
  if(!self.started) {
    if(![self.writer startWriting]) { self.failure=self.writer.error; cuStopRecording=1; return; }
    [self.writer startSessionAtSourceTime:CMSampleBufferGetPresentationTimeStamp(sample)];
    self.started=YES;
  }
  if(!self.input.readyForMoreMediaData) return;
  if([self.input appendSampleBuffer:sample]) self.last=CMSampleBufferGetPresentationTimeStamp(sample);
  else { self.failure=self.writer.error; cuStopRecording=1; }
}
@end

static void cuWait(dispatch_semaphore_t sem, NSTimeInterval seconds, BOOL starting) {
  NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:seconds];
  while(dispatch_semaphore_wait(sem,DISPATCH_TIME_NOW)!=0) {
    if(starting && (cuStopRecording || cuRecordingOwnerClosed()))
      @throw [NSException exceptionWithName:@"cancelled" reason:@"recording owner closed during startup; partial file retained" userInfo:nil];
    if(deadline.timeIntervalSinceNow<=0) @throw [NSException exceptionWithName:@"recording" reason:@"screen recorder timed out" userInfo:nil];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  }
}
static id cuRecord(NSDictionary *args) {
  cuRecordingOwnerPipe=[args[@"owner_pipe"] boolValue];
  signal(SIGINT,cuRecordingSignal);signal(SIGTERM,cuRecordingSignal);
  if(!CGPreflightScreenCaptureAccess()) @throw [NSException exceptionWithName:@"permission" reason:@"Screen Recording permission is missing" userInfo:nil];
  NSString *file=args[@"file"];
  if(![file isKindOfClass:NSString.class] || ![file isAbsolutePath] || [[NSFileManager defaultManager] fileExistsAtPath:file])
    @throw [NSException exceptionWithName:@"recording" reason:@"recording needs a new absolute output path" userInfo:nil];
  pid_t targetPid=[args[@"targetPid"] isKindOfClass:NSNumber.class]?[args[@"targetPid"] intValue]:0;
  BOOL onScreenOnly=(targetPid<=0);
  __block SCShareableContent *content; __block NSError *error;
  dispatch_semaphore_t sem=dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:onScreenOnly completionHandler:^(SCShareableContent *c,NSError *e){ content=c;error=e;dispatch_semaphore_signal(sem); }];
  cuWait(sem,15,YES);
  if(error) @throw [NSException exceptionWithName:@"recording" reason:error.localizedDescription userInfo:nil];
  SCDisplay *display=nil;
  for(SCDisplay *d in content.displays) if(d.displayID==[args[@"displayID"] unsignedIntValue]) display=d;
  if(!display) @throw [NSException exceptionWithName:@"recording" reason:@"recording display is unavailable" userInfo:nil];
  CGRect bounds=CGDisplayBounds(display.displayID), displayRect=CGRectMake(0,0,bounds.size.width,bounds.size.height), crop=displayRect;
  NSArray *region=args[@"region"];
  if(region) {
    if(![region isKindOfClass:NSArray.class] || region.count!=4) @throw [NSException exceptionWithName:@"recording" reason:@"region must be [x,y,w,h]" userInfo:nil];
    CGRect requested=CGRectMake([region[0] doubleValue]-bounds.origin.x,[region[1] doubleValue]-bounds.origin.y,[region[2] doubleValue],[region[3] doubleValue]);
    if(!isfinite(requested.origin.x)||!isfinite(requested.origin.y)||!isfinite(requested.size.width)||!isfinite(requested.size.height)||requested.size.width<=0||requested.size.height<=0)
      @throw [NSException exceptionWithName:@"recording" reason:@"recording region must have finite positive dimensions" userInfo:nil];
    crop=CGRectIntersection(displayRect,requested);
    if(CGRectIsNull(crop)||CGRectIsEmpty(crop)||crop.size.width<2||crop.size.height<2)
      @throw [NSException exceptionWithName:@"recording" reason:@"recording region must intersect the selected display" userInfo:nil];
  }
  double rawFps=[args[@"fps"] isKindOfClass:NSNumber.class]?[args[@"fps"] doubleValue]:30.0;
  if(!isfinite(rawFps)) rawFps=30.0;
  int fps=(int)llround(fmin(60.0,fmax(1.0,rawFps)));
  double nativeScale=1.0;
  CGDisplayModeRef dmode=CGDisplayCopyDisplayMode(display.displayID);
  if(dmode) {
    size_t pw=CGDisplayModeGetPixelWidth(dmode);
    if(bounds.size.width>0 && pw>0) nativeScale=(double)pw/bounds.size.width;
    CGDisplayModeRelease(dmode);
  }
  if(!isfinite(nativeScale) || nativeScale<1.0) nativeScale=1.0;
  double reqScale=[args[@"scale"] isKindOfClass:NSNumber.class]?[args[@"scale"] doubleValue]:1.0;
  double scale=(isfinite(reqScale) && reqScale>=1.0)?MIN(reqScale,MAX(nativeScale,1.0)):1.0;
  double maxEdge=fmax(crop.size.width*scale,crop.size.height*scale);
  if(maxEdge>4096.0 && maxEdge>0.0) scale*=4096.0/maxEdge;
  SCStreamConfiguration *config=[SCStreamConfiguration new];
  config.sourceRect=crop;
  // Even dimensions for H.264, scaled by requested pixel scale up to native display density and 4096px encoder limit.
  size_t outW=MAX((size_t)2,(((size_t)llround(crop.size.width*scale))/2)*2);
  size_t outH=MAX((size_t)2,(((size_t)llround(crop.size.height*scale))/2)*2);
  config.width=outW;config.height=outH;
  config.minimumFrameInterval=CMTimeMake(1,fps);
  config.queueDepth=(fps>=45)?6:4;
  config.pixelFormat=kCVPixelFormatType_32BGRA;
  config.showsCursor=NO;config.capturesAudio=NO;
  CURecorder *rec=[CURecorder new];
  rec.writer=[[AVAssetWriter alloc] initWithURL:[NSURL fileURLWithPath:file] fileType:AVFileTypeQuickTimeMovie error:&error];
  if(!rec.writer) @throw [NSException exceptionWithName:@"recording" reason:error.localizedDescription userInfo:nil];
  double pixelsPerSec=(double)outW*(double)outH*(double)fps;
  NSInteger bitrate=(NSInteger)MIN(50000000.0,MAX(6000000.0,pixelsPerSec*0.22));
  NSDictionary *compression=@{
    AVVideoAverageBitRateKey:@(bitrate),
    AVVideoExpectedSourceFrameRateKey:@(fps),
    AVVideoMaxKeyFrameIntervalKey:@(fps*2),
    AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel,
    AVVideoAllowFrameReorderingKey:@NO,
  };
  NSDictionary *colorProps=@{
    AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,
    AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,
    AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2,
  };
  rec.input=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{
    AVVideoCodecKey:AVVideoCodecTypeH264,
    AVVideoWidthKey:@(outW),
    AVVideoHeightKey:@(outH),
    AVVideoCompressionPropertiesKey:compression,
    AVVideoColorPropertiesKey:colorProps,
  }];
  rec.input.expectsMediaDataInRealTime=YES;
  if(![rec.writer canAddInput:rec.input]) @throw [NSException exceptionWithName:@"recording" reason:@"video encoder unavailable" userInfo:nil];
  [rec.writer addInput:rec.input];
  dispatch_queue_t queue=dispatch_queue_create("net.codewhale.recording",DISPATCH_QUEUE_SERIAL);
  BOOL includeAgentCursor=[args[@"includeAgentCursor"] boolValue];
  SCContentFilter *filter=nil;
  BOOL unobstructed=NO;
  if(targetPid>0) {
    SCRunningApplication *targetApp=nil, *cuApp=nil;
    for(SCRunningApplication *a in content.applications) {
      if(a.processID==targetPid) targetApp=a;
      if(includeAgentCursor && [a.bundleIdentifier isEqualToString:@"net.codewhale.computer-use"]) cuApp=a;
    }
    if(targetApp) {
      NSMutableArray<SCRunningApplication *> *keepApps=[NSMutableArray arrayWithObject:targetApp];
      NSMutableArray<SCWindow *> *exceptWins=[NSMutableArray array];
      if(cuApp && cuApp.processID!=targetPid) {
        [keepApps addObject:cuApp];
        for(SCWindow *w in content.windows) {
          if(w.owningApplication.processID!=cuApp.processID) continue;
          BOOL isCursor=(w.windowLayer==NSScreenSaverWindowLevel) || [w.title isEqualToString:@"Agent cursor"] || [w.title isEqualToString:@"Codewhale agent cursor"];
          if(!isCursor) [exceptWins addObject:w];
        }
      }
      filter=[[SCContentFilter alloc] initWithDisplay:display includingApplications:keepApps exceptingWindows:exceptWins];
      unobstructed=YES;
    }
  }
  if(!filter) filter=[[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
  SCStream *stream=[[SCStream alloc] initWithFilter:filter configuration:config delegate:rec];
  if(![stream addStreamOutput:rec type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&error])
    @throw [NSException exceptionWithName:@"recording" reason:error.localizedDescription userInfo:nil];
  if(cuStopRecording || cuRecordingOwnerClosed())
    @throw [NSException exceptionWithName:@"cancelled" reason:@"recording owner closed before capture started" userInfo:nil];
  [stream startCaptureWithCompletionHandler:^(NSError *e){error=e;dispatch_semaphore_signal(sem);}];cuWait(sem,15,YES);
  if(error) @throw [NSException exceptionWithName:@"recording" reason:error.localizedDescription userInfo:nil];
  printf("{\"ready\":true,\"width\":%zu,\"height\":%zu,\"fps\":%d,\"scale\":%.2f,\"unobstructed\":%s}\n",outW,outH,fps,scale,unobstructed?"true":"false");fflush(stdout);
  double duration=[args[@"durationSec"] doubleValue];
  NSDate *deadline=duration>0?[NSDate dateWithTimeIntervalSinceNow:duration]:nil;
  while(!cuStopRecording && !cuRecordingOwnerClosed() && (!deadline || deadline.timeIntervalSinceNow>0))
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
  CMTime stoppedAt=CMClockGetTime(CMClockGetHostTimeClock());
  if(!rec.ended) { [stream stopCaptureWithCompletionHandler:^(NSError *e){error=e;dispatch_semaphore_signal(sem);}];cuWait(sem,15,NO); }
  dispatch_sync(queue,^{}); // Drain frames before finalizing the file.
  NSError *interruption=rec.failure?:error;
  if(!rec.started || rec.writer.status!=AVAssetWriterStatusWriting) {
    if(!rec.started) [rec.writer cancelWriting];
    @throw [NSException exceptionWithName:@"recording" reason:interruption.localizedDescription?:@"no complete video frames received" userInfo:nil];
  }
  cuFinishRecording(rec,stoppedAt);
  [rec.writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(sem);}];cuWait(sem,15,NO);
  if(rec.writer.status!=AVAssetWriterStatusCompleted) @throw [NSException exceptionWithName:@"recording" reason:rec.writer.error.localizedDescription?:@"video finalization failed" userInfo:nil];
  NSMutableDictionary *result=[@{@"finished":@YES,@"width":@(config.width),@"height":@(config.height)} mutableCopy];
  if(interruption) result[@"interrupted"]=interruption.localizedDescription?:@"the capture stopped";
  return result;
}
