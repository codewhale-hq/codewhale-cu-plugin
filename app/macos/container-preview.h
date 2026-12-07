#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreVideo/CoreVideo.h>
#import <QuartzCore/QuartzCore.h>
#include <math.h>

static NSColor *cuPreviewColor(uint8_t r, uint8_t g, uint8_t b, CGFloat a) {
  return [NSColor colorWithSRGBRed:(CGFloat)r / 255.0 green:(CGFloat)g / 255.0 blue:(CGFloat)b / 255.0 alpha:a];
}

static CGImageRef cuCodewhaleCursorImage(void) {
  static CGImageRef cached = NULL;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    const size_t pxSide = 64;
    const CGFloat ptSide = 32.0;
    const CGFloat pad = 5.0;
    const CGFloat s = 0.20;
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, pxSide, pxSide, 8, pxSide * 4, rgb, (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst));
    CGColorSpaceRelease(rgb);
    if(!ctx) return;
    CGContextScaleCTM(ctx, 2.0, 2.0);
    CGContextTranslateCTM(ctx, 0, ptSide);
    CGContextScaleCTM(ctx, 1.0, -1.0);
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathMoveToPoint(path, NULL, pad, pad);
    CGPathAddLineToPoint(path, NULL, pad + 90.0 * s, pad + 68.0 * s);
    CGPathAddLineToPoint(path, NULL, pad + 48.0 * s, pad + 74.0 * s);
    CGPathAddLineToPoint(path, NULL, pad + 29.0 * s, pad + 112.0 * s);
    CGPathCloseSubpath(path);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSaveGState(ctx);
    CGColorRef shadowColor = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.55);
    CGContextSetShadowWithColor(ctx, CGSizeMake(0.0, -1.0), 2.5, shadowColor);
    CGColorRelease(shadowColor);
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.96);
    CGContextSetLineWidth(ctx, 3.4);
    CGContextAddPath(ctx, path);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGContextSetRGBFillColor(ctx, (CGFloat)0x69 / 255.0, (CGFloat)0xDA / 255.0, (CGFloat)0xE4 / 255.0, 1.0);
    CGContextAddPath(ctx, path);
    CGContextFillPath(ctx);
    CGContextSetRGBStrokeColor(ctx, (CGFloat)0x14 / 255.0, (CGFloat)0x23 / 255.0, (CGFloat)0x3B / 255.0, 1.0);
    CGContextSetLineWidth(ctx, 1.4);
    CGContextAddPath(ctx, path);
    CGContextStrokePath(ctx);
    CGPathRelease(path);
    cached = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
  });
  return cached;
}

static CGImageRef cuNeutralCursorImage(void) {
  static CGImageRef cached = NULL;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    const size_t pxSide = 64;
    const CGFloat ptSide = 32.0;
    const CGFloat pad = 5.0;
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, pxSide, pxSide, 8, pxSide * 4, rgb, (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst));
    CGColorSpaceRelease(rgb);
    if(!ctx) return;
    CGContextScaleCTM(ctx, 2.0, 2.0);
    CGContextTranslateCTM(ctx, 0, ptSide);
    CGContextScaleCTM(ctx, 1.0, -1.0);
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathMoveToPoint(path, NULL, pad, pad);
    CGPathAddLineToPoint(path, NULL, pad, pad + 17.5);
    CGPathAddLineToPoint(path, NULL, pad + 4.3, pad + 13.6);
    CGPathAddLineToPoint(path, NULL, pad + 7.4, pad + 20.0);
    CGPathAddLineToPoint(path, NULL, pad + 9.8, pad + 18.8);
    CGPathAddLineToPoint(path, NULL, pad + 6.7, pad + 12.6);
    CGPathAddLineToPoint(path, NULL, pad + 12.0, pad + 12.3);
    CGPathCloseSubpath(path);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSaveGState(ctx);
    CGColorRef shadowColor = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.40);
    CGContextSetShadowWithColor(ctx, CGSizeMake(0.0, -1.0), 2.0, shadowColor);
    CGColorRelease(shadowColor);
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.98);
    CGContextSetLineWidth(ctx, 2.6);
    CGContextAddPath(ctx, path);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGContextSetRGBFillColor(ctx, 0.06, 0.06, 0.06, 1.0);
    CGContextAddPath(ctx, path);
    CGContextFillPath(ctx);
    CGPathRelease(path);
    cached = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
  });
  return cached;
}

@interface CUContainerActionButton : NSButton
@end
@implementation CUContainerActionButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface CUContainerHoverPillView : NSView
@end
@implementation CUContainerHoverPillView
- (NSView *)hitTest:(NSPoint)point { return nil; }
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
@property(retain) CALayer *cursorLayer;
@property(retain) NSTextField *placeholder;
@property(retain) CUContainerHoverPillView *hoverPill;
@property(retain) NSTextField *hoverPillLabel;
@property(retain) NSTrackingArea *hoverTracking;
@property(copy) NSString *hoverHint;
@property(copy) void (^onClickZoom)(void);
@property(assign) CGSize frameSize;
@property(assign) CGFloat normX;
@property(assign) CGFloat normY;
@property(assign) CGPoint lastCursorPoint;
@property(assign) NSPoint mouseDownPoint;
@property(assign) BOOL mouseDownActive;
@property(assign) BOOL hovering;
@property(assign) BOOL hasCursor;
@property(assign) BOOL reduceMotionOverride;
@property(assign) BOOL unbrandedOverride;
@property(retain) NSTimer *cursorFade;
- (void)presentSurface:(IOSurfaceRef)surface size:(CGSize)size;
- (void)clearVideo;
- (void)setHoverHintText:(NSString *)text;
- (void)setUnbrandedMode:(BOOL)unbranded;
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click clicks:(NSInteger)clicks kind:(NSString *)kind hasFrom:(BOOL)hasFrom fromNormX:(CGFloat)fromNx fromNormY:(CGFloat)fromNy scrollDx:(double)scrollDx scrollDy:(double)scrollDy;
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click;
- (void)hideCursor;
@end

@implementation CUContainerVideoView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if(self) {
    self.wantsLayer = YES;
    self.layer.backgroundColor = cuPreviewColor(0x05, 0x07, 0x0B, 1.0).CGColor;
    self.videoLayer = [CALayer layer];
    self.videoLayer.contentsGravity = kCAGravityResizeAspect;
    self.videoLayer.masksToBounds = YES;
    [self.layer addSublayer:self.videoLayer];
    self.overlayLayer = [CALayer layer];
    self.overlayLayer.masksToBounds = YES;
    [self.layer addSublayer:self.overlayLayer];
    self.cursorLayer = [CALayer layer];
    self.cursorLayer.bounds = CGRectMake(0, 0, 32, 32);
    self.cursorLayer.anchorPoint = CGPointMake(5.0 / 32.0, 1.0 - 5.0 / 32.0);
    self.cursorLayer.contentsScale = 2.0;
    self.cursorLayer.contents = (id)(cuInitialUnbrandedSetting() ? cuNeutralCursorImage() : cuCodewhaleCursorImage());
    self.cursorLayer.opacity = 0;
    [self.overlayLayer addSublayer:self.cursorLayer];
    self.placeholder = [NSTextField labelWithString:@"Starting live container view…"];
    self.placeholder.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    self.placeholder.textColor = cuPreviewColor(0xB2, 0xBF, 0xCD, 0.78);
    self.placeholder.alignment = NSTextAlignmentCenter;
    self.placeholder.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin | NSViewMaxYMargin;
    self.placeholder.frame = NSMakeRect(16, (NSHeight(frame) - 20) / 2, MAX(40, NSWidth(frame) - 32), 20);
    [self addSubview:self.placeholder];
    self.hoverPill = [[[CUContainerHoverPillView alloc] initWithFrame:NSMakeRect(0, 10, 200, 26)] autorelease];
    self.hoverPill.wantsLayer = YES;
    self.hoverPill.layer.cornerRadius = 13;
    self.hoverPill.layer.backgroundColor = cuPreviewColor(0x09, 0x0E, 0x19, 0.88).CGColor;
    self.hoverPill.layer.borderWidth = 1.0;
    self.hoverPill.layer.borderColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.16].CGColor;
    self.hoverPill.layer.opacity = 0.0;
    self.hoverPillLabel = [NSTextField labelWithString:@"Click to focus app"];
    self.hoverPillLabel.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    self.hoverPillLabel.textColor = cuPreviewColor(0xED, 0xF1, 0xF7, 1.0);
    self.hoverPillLabel.alignment = NSTextAlignmentCenter;
    self.hoverPillLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    [self.hoverPill addSubview:self.hoverPillLabel];
    [self addSubview:self.hoverPill];
    self.normX = -1;
    self.normY = -1;
  }
  return self;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (void)resetCursorRects {
  [super resetCursorRects];
  [self addCursorRect:self.bounds cursor:[NSCursor pointingHandCursor]];
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if(self.hoverTracking) [self removeTrackingArea:self.hoverTracking];
  NSTrackingAreaOptions opts = NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect;
  self.hoverTracking = [[[NSTrackingArea alloc] initWithRect:self.bounds options:opts owner:self userInfo:nil] autorelease];
  [self addTrackingArea:self.hoverTracking];
}
- (void)layoutHoverPill {
  if(!self.hoverPill || !self.hoverPillLabel) return;
  [self.hoverPillLabel sizeToFit];
  CGFloat maxW = MAX(80.0, NSWidth(self.bounds) - 24.0);
  CGFloat pillW = MIN(maxW, MAX(120.0, NSWidth(self.hoverPillLabel.frame) + 24.0));
  CGFloat pillH = 26.0;
  self.hoverPill.frame = NSMakeRect(floor((NSWidth(self.bounds) - pillW) / 2.0), 10.0, pillW, pillH);
  self.hoverPillLabel.frame = NSMakeRect(10.0, 5.0, MAX(20.0, pillW - 20.0), 16.0);
}
- (void)setHoverHintText:(NSString *)text {
  NSString *next = text.length ? text : @"Click to focus app";
  if([self.hoverHint isEqualToString:next]) return;
  self.hoverHint = next;
  self.hoverPillLabel.stringValue = next;
  self.toolTip = next;
  [self setAccessibilityLabel:next];
  [self layoutHoverPill];
}
- (void)setUnbrandedMode:(BOOL)unbranded {
  self.unbrandedOverride = unbranded;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.cursorLayer.contents = (id)(unbranded ? cuNeutralCursorImage() : cuCodewhaleCursorImage());
  [CATransaction commit];
}
- (void)setHoverPillVisible:(BOOL)visible {
  if(!self.hoverPill) return;
  BOOL reduceMotion = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion || self.reduceMotionOverride;
  [CATransaction begin];
  if(reduceMotion) {
    [CATransaction setDisableActions:YES];
  } else {
    [CATransaction setAnimationDuration:0.14];
  }
  self.hoverPill.layer.opacity = visible ? 1.0f : 0.0f;
  [CATransaction commit];
}
- (void)mouseEntered:(NSEvent *)event {
  self.hovering = YES;
  [self layoutHoverPill];
  [self setHoverPillVisible:YES];
}
- (void)mouseExited:(NSEvent *)event {
  self.hovering = NO;
  self.mouseDownActive = NO;
  [self setHoverPillVisible:NO];
}
- (void)mouseDown:(NSEvent *)event {
  self.mouseDownPoint = [self convertPoint:event.locationInWindow fromView:nil];
  self.mouseDownActive = YES;
}
- (void)mouseUp:(NSEvent *)event {
  if(!self.mouseDownActive) return;
  self.mouseDownActive = NO;
  NSPoint up = [self convertPoint:event.locationInWindow fromView:nil];
  if(hypot(up.x - self.mouseDownPoint.x, up.y - self.mouseDownPoint.y) > 4.0) return;
  if(!NSPointInRect(up, self.bounds)) return;
  if(self.onClickZoom) self.onClickZoom();
}
- (void)layout {
  [super layout];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.videoLayer.frame = self.bounds;
  self.overlayLayer.frame = self.bounds;
  [CATransaction commit];
  [self layoutHoverPill];
  if(self.hasCursor && self.window && self.window.isVisible) {
    CGRect r = [self renderedContentRect];
    CGPoint pt = CGPointMake(r.origin.x + self.normX * r.size.width, r.origin.y + (1.0 - self.normY) * r.size.height);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    self.cursorLayer.position = pt;
    self.cursorLayer.opacity = 1.0f;
    [CATransaction commit];
    self.lastCursorPoint = pt;
  }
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
  if(self.hasCursor && self.window && self.window.isVisible) {
    CGRect r = [self renderedContentRect];
    CGPoint pt = CGPointMake(r.origin.x + self.normX * r.size.width, r.origin.y + (1.0 - self.normY) * r.size.height);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    self.cursorLayer.position = pt;
    self.cursorLayer.opacity = 1.0f;
    [CATransaction commit];
    self.lastCursorPoint = pt;
  }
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
- (void)spawnClickRingAt:(CGPoint)pt color:(NSColor *)color delay:(CFTimeInterval)delay maxScale:(CGFloat)maxScale {
  CAShapeLayer *ring = [CAShapeLayer layer];
  ring.bounds = CGRectMake(0, 0, 26, 26);
  ring.position = pt;
  CGPathRef p = CGPathCreateWithEllipseInRect(ring.bounds, NULL);
  ring.path = p;
  CGPathRelease(p);
  ring.fillColor = [color colorWithAlphaComponent:0.22].CGColor;
  ring.strokeColor = [color colorWithAlphaComponent:0.95].CGColor;
  ring.lineWidth = 1.8;
  ring.opacity = 0;
  [self.overlayLayer insertSublayer:ring below:self.cursorLayer];
  CABasicAnimation *sc = [CABasicAnimation animationWithKeyPath:@"transform.scale"];
  sc.fromValue = @0.35; sc.toValue = @(maxScale);
  CABasicAnimation *op = [CABasicAnimation animationWithKeyPath:@"opacity"];
  op.fromValue = @0.9; op.toValue = @0.0;
  CAAnimationGroup *grp = [CAAnimationGroup animation];
  grp.animations = @[sc, op];
  grp.duration = 0.38;
  grp.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  if(delay > 0) {
    grp.beginTime = CACurrentMediaTime() + delay;
    grp.fillMode = kCAFillModeBackwards;
  }
  [CATransaction begin];
  [CATransaction setCompletionBlock:^{ [ring removeFromSuperlayer]; }];
  [ring addAnimation:grp forKey:@"pulse"];
  [CATransaction commit];
}
- (void)spawnWakeFrom:(CGPoint)fromPt to:(CGPoint)toPt {
  CAShapeLayer *wake = [CAShapeLayer layer];
  CGMutablePathRef path = CGPathCreateMutable();
  CGPathMoveToPoint(path, NULL, fromPt.x, fromPt.y);
  CGPathAddLineToPoint(path, NULL, toPt.x, toPt.y);
  wake.path = path;
  CGPathRelease(path);
  wake.strokeColor = (self.unbrandedOverride ? cuPreviewColor(0xE8, 0xEC, 0xF2, 0.45) : cuPreviewColor(0x69, 0xDA, 0xE4, 0.5)).CGColor;
  wake.fillColor = nil;
  wake.lineWidth = 2.0;
  wake.lineCap = kCALineCapRound;
  wake.opacity = 0;
  [self.overlayLayer insertSublayer:wake below:self.cursorLayer];
  CABasicAnimation *op = [CABasicAnimation animationWithKeyPath:@"opacity"];
  op.fromValue = @0.55; op.toValue = @0.0;
  op.duration = 0.26;
  op.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  [CATransaction begin];
  [CATransaction setCompletionBlock:^{ [wake removeFromSuperlayer]; }];
  [wake addAnimation:op forKey:@"wake"];
  [CATransaction commit];
}
- (void)spawnDragPathFrom:(CGPoint)fromPt to:(CGPoint)toPt {
  CAShapeLayer *drag = [CAShapeLayer layer];
  CGMutablePathRef path = CGPathCreateMutable();
  CGPathAddEllipseInRect(path, NULL, CGRectMake(fromPt.x - 3.5, fromPt.y - 3.5, 7.0, 7.0));
  CGPathMoveToPoint(path, NULL, fromPt.x, fromPt.y);
  CGPathAddLineToPoint(path, NULL, toPt.x, toPt.y);
  drag.path = path;
  CGPathRelease(path);
  drag.strokeColor = (self.unbrandedOverride ? cuPreviewColor(0xE8, 0xEC, 0xF2, 0.78) : cuPreviewColor(0x69, 0xDA, 0xE4, 0.85)).CGColor;
  drag.fillColor = (self.unbrandedOverride ? cuPreviewColor(0xE8, 0xEC, 0xF2, 0.3) : cuPreviewColor(0x69, 0xDA, 0xE4, 0.35)).CGColor;
  drag.lineWidth = 1.8;
  drag.lineDashPattern = @[@5, @4];
  drag.lineCap = kCALineCapRound;
  drag.opacity = 0;
  [self.overlayLayer insertSublayer:drag below:self.cursorLayer];
  CABasicAnimation *op = [CABasicAnimation animationWithKeyPath:@"opacity"];
  op.fromValue = @0.85; op.toValue = @0.0;
  op.duration = 0.9;
  op.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseIn];
  [CATransaction begin];
  [CATransaction setCompletionBlock:^{ [drag removeFromSuperlayer]; }];
  [drag addAnimation:op forKey:@"drag"];
  [CATransaction commit];
}
- (void)spawnScrollCueAt:(CGPoint)pt dx:(double)dx dy:(double)dy {
  CAShapeLayer *chev = [CAShapeLayer layer];
  chev.bounds = CGRectMake(0, 0, 16, 16);
  chev.position = pt;
  CGMutablePathRef p = CGPathCreateMutable();
  CGFloat shiftX = 0, shiftY = 0;
  if(fabs(dx) > fabs(dy)) {
    if(dx > 0) {
      CGPathMoveToPoint(p, NULL, 5, 3); CGPathAddLineToPoint(p, NULL, 11, 8); CGPathAddLineToPoint(p, NULL, 5, 13);
      shiftX = 10.0;
    } else {
      CGPathMoveToPoint(p, NULL, 11, 3); CGPathAddLineToPoint(p, NULL, 5, 8); CGPathAddLineToPoint(p, NULL, 11, 13);
      shiftX = -10.0;
    }
  } else {
    if(dy > 0) {
      CGPathMoveToPoint(p, NULL, 3, 5); CGPathAddLineToPoint(p, NULL, 8, 11); CGPathAddLineToPoint(p, NULL, 13, 5);
      shiftY = 10.0;
    } else {
      CGPathMoveToPoint(p, NULL, 3, 11); CGPathAddLineToPoint(p, NULL, 8, 5); CGPathAddLineToPoint(p, NULL, 13, 11);
      shiftY = -10.0;
    }
  }
  chev.path = p;
  CGPathRelease(p);
  chev.strokeColor = (self.unbrandedOverride ? cuPreviewColor(0xE8, 0xEC, 0xF2, 0.9) : cuPreviewColor(0x69, 0xDA, 0xE4, 0.95)).CGColor;
  chev.fillColor = nil;
  chev.lineWidth = 2.0;
  chev.lineCap = kCALineCapRound;
  chev.lineJoin = kCALineJoinRound;
  chev.opacity = 0;
  [self.overlayLayer insertSublayer:chev below:self.cursorLayer];
  CABasicAnimation *mv = [CABasicAnimation animationWithKeyPath:@"position"];
  mv.fromValue = [NSValue valueWithPoint:NSMakePoint(pt.x, pt.y)];
  mv.toValue = [NSValue valueWithPoint:NSMakePoint(pt.x + shiftX, pt.y + shiftY)];
  CABasicAnimation *op = [CABasicAnimation animationWithKeyPath:@"opacity"];
  op.fromValue = @0.9; op.toValue = @0.0;
  CAAnimationGroup *grp = [CAAnimationGroup animation];
  grp.animations = @[mv, op];
  grp.duration = 0.42;
  grp.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
  [CATransaction begin];
  [CATransaction setCompletionBlock:^{ [chev removeFromSuperlayer]; }];
  [chev addAnimation:grp forKey:@"scroll"];
  [CATransaction commit];
}
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click clicks:(NSInteger)clicks kind:(NSString *)kind hasFrom:(BOOL)hasFrom fromNormX:(CGFloat)fromNx fromNormY:(CGFloat)fromNy scrollDx:(double)scrollDx scrollDy:(double)scrollDy {
  if(!self.window || !self.window.isVisible) return;
  if(nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
  BOOL wasVisible = self.hasCursor;
  CGPoint prevPt = self.lastCursorPoint;
  self.normX = nx;
  self.normY = ny;
  self.hasCursor = YES;
  CGRect r = [self renderedContentRect];
  CGPoint pt = CGPointMake(r.origin.x + nx * r.size.width, r.origin.y + (1.0 - ny) * r.size.height);
  self.lastCursorPoint = pt;
  BOOL reduceMotion = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion || self.reduceMotionOverride;
  BOOL animate = !reduceMotion && wasVisible;
  [CATransaction begin];
  [CATransaction setDisableActions:!animate];
  if(animate) {
    [CATransaction setAnimationDuration:0.18];
    [CATransaction setAnimationTimingFunction:[CAMediaTimingFunction functionWithControlPoints:0.22f :1.0f :0.36f :1.0f]];
  }
  self.cursorLayer.position = pt;
  self.cursorLayer.opacity = 1.0f;
  [CATransaction commit];
  if(!reduceMotion) {
    if(wasVisible && hypot(pt.x - prevPt.x, pt.y - prevPt.y) > 18.0) {
      [self spawnWakeFrom:prevPt to:pt];
    }
    if(hasFrom) {
      CGPoint fromPt = CGPointMake(r.origin.x + fromNx * r.size.width, r.origin.y + (1.0 - fromNy) * r.size.height);
      if(hypot(pt.x - fromPt.x, pt.y - fromPt.y) > 6.0) [self spawnDragPathFrom:fromPt to:pt];
    }
    if(scrollDx != 0 || scrollDy != 0 || [kind isEqualToString:@"scroll"]) {
      [self spawnScrollCueAt:pt dx:scrollDx dy:scrollDy];
    }
    NSInteger effectiveClicks = clicks > 0 ? clicks : (click ? 1 : 0);
    if([kind isEqualToString:@"double_click"] && effectiveClicks < 2) effectiveClicks = 2;
    if(effectiveClicks >= 1) {
      BOOL isRight = [kind isEqualToString:@"right_click"] || [kind isEqualToString:@"context"];
      NSColor *ringColor = isRight ? cuPreviewColor(0xF0, 0xBE, 0x82, 1.0) : (self.unbrandedOverride ? cuPreviewColor(0xE8, 0xEC, 0xF2, 0.92) : cuPreviewColor(0x69, 0xDA, 0xE4, 1.0));
      [self spawnClickRingAt:pt color:ringColor delay:0.0 maxScale:1.4];
      if(effectiveClicks >= 2) {
        [self spawnClickRingAt:pt color:ringColor delay:0.11 maxScale:1.65];
      }
    }
  }
  [self.cursorFade invalidate];
  self.cursorFade = [NSTimer scheduledTimerWithTimeInterval:6.0 target:self selector:@selector(hideCursorTimer:) userInfo:nil repeats:NO];
}
- (void)showCursorAtNormX:(CGFloat)nx normY:(CGFloat)ny click:(BOOL)click {
  [self showCursorAtNormX:nx normY:ny click:click clicks:(click ? 1 : 0) kind:nil hasFrom:NO fromNormX:0 fromNormY:0 scrollDx:0 scrollDy:0];
}
- (void)hideCursorTimer:(NSTimer *)timer {
  self.cursorFade = nil;
  [self hideCursor];
}
- (void)hideCursor {
  [self.cursorFade invalidate];
  self.cursorFade = nil;
  self.hasCursor = NO;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.cursorLayer.opacity = 0;
  [CATransaction commit];
}
- (void)dealloc {
  [self.cursorFade invalidate];
  [_cursorFade release];
  [_hoverTracking release];
  [_hoverPill release];
  [_hoverPillLabel release];
  [_hoverHint release];
  [_onClickZoom release];
  [_videoLayer release];
  [_overlayLayer release];
  [_cursorLayer release];
  [_placeholder release];
  [super dealloc];
}
@end

API_AVAILABLE(macos(14.0))
@interface CUContainerPreviewController : NSObject <SCStreamOutput, SCStreamDelegate, NSWindowDelegate>
@property(retain) CUContainerWindow *panel;
@property(retain) NSView *headerBar;
@property(retain) NSView *headerTopHighlight;
@property(retain) NSView *headerBottomBorder;
@property(retain) NSImageView *brandIconView;
@property(retain) NSView *statusDot;
@property(retain) NSTextField *titleLabel;
@property(retain) NSTextField *subtitleLabel;
@property(retain) CUContainerActionButton *returnButton;
@property(retain) CUContainerActionButton *pauseButton;
@property(retain) CUContainerActionButton *stopButton;
@property(retain) CUContainerActionButton *hideButton;
@property(retain) CUContainerVideoView *videoView;
@property(retain) SCStream *stream;
@property(retain) SCStreamConfiguration *streamConfig;
@property(assign) dispatch_queue_t sampleQueue;
@property(retain) NSDictionary *state;
@property(retain) NSDictionary *renderedHeader;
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
@property(assign) BOOL autoShowPreviewPref;
@property(assign) BOOL reduceMotionPref;
@property(assign) BOOL unbrandedPref;
@property(assign) BOOL hasAppliedSettings;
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
    _unbrandedPref = cuInitialUnbrandedSetting();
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
  btn.contentTintColor = tint ?: cuPreviewColor(0xED, 0xF1, 0xF7, 0.92);
  btn.toolTip = tip;
  btn.accessibilityLabel = tip;
  btn.target = self;
  btn.action = action;
  btn.wantsLayer = YES;
  btn.layer.cornerRadius = 7;
  btn.layer.backgroundColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.06].CGColor;
  btn.layer.borderWidth = 1.0;
  btn.layer.borderColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.10].CGColor;
  return btn;
}
- (NSImage *)headerBrandImageForUnbranded:(BOOL)unbranded {
  if(unbranded) {
    NSImage *sym = [NSImage imageWithSystemSymbolName:@"macwindow" accessibilityDescription:@"Computer Use"];
    if(!sym) sym = [NSImage imageWithSystemSymbolName:@"desktopcomputer" accessibilityDescription:@"Computer Use"];
    if(sym) return sym;
  }
  NSImage *brandImg = nil;
  NSString *appIconPath = [NSBundle.mainBundle pathForResource:@"AppIcon" ofType:@"icns"];
  if(appIconPath.length) brandImg = [[[NSImage alloc] initWithContentsOfFile:appIconPath] autorelease];
  if(!brandImg) {
    NSString *menuIconPath = [NSBundle.mainBundle pathForResource:@"MenuBarIcon" ofType:@"png"];
    if(menuIconPath.length) brandImg = [[[NSImage alloc] initWithContentsOfFile:menuIconPath] autorelease];
  }
  if(!brandImg) brandImg = NSApp.applicationIconImage;
  return brandImg;
}
- (void)buildPanel {
  NSScreen *screen = cuPhysicalScreen(nil, [self currentVirtualDisplayId]);
  NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1280, 800);
  CGFloat w = MIN(460, MAX(320, NSWidth(visible) - 32));
  CGFloat h = MIN(316, MAX(224, NSHeight(visible) - 32));
  NSRect frame = NSMakeRect(NSMaxX(visible) - w - 16, NSMinY(visible) + 16, w, h);
  self.panel = [[[CUContainerWindow alloc] initWithContentRect:frame
                                                     styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel | NSWindowStyleMaskResizable
                                                       backing:NSBackingStoreBuffered
                                                         defer:NO] autorelease];
  self.panel.title = self.unbrandedPref ? @"App Container" : @"Codewhale Container";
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
  root.layer.backgroundColor = cuPreviewColor(0x09, 0x0E, 0x19, 0.98).CGColor;
  root.layer.borderWidth = 1.0;
  root.layer.borderColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.14].CGColor;
  self.panel.contentView = root;

  CGFloat barH = 40;
  self.headerBar = [[[NSView alloc] initWithFrame:NSMakeRect(0, h - barH, w, barH)] autorelease];
  self.headerBar.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
  self.headerBar.wantsLayer = YES;
  self.headerBar.layer.backgroundColor = cuPreviewColor(0x0D, 0x14, 0x22, 0.98).CGColor;
  [root addSubview:self.headerBar];

  self.headerTopHighlight = [[[NSView alloc] initWithFrame:NSMakeRect(0, barH - 1, w, 1)] autorelease];
  self.headerTopHighlight.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
  self.headerTopHighlight.wantsLayer = YES;
  self.headerTopHighlight.layer.backgroundColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.16].CGColor;
  [self.headerBar addSubview:self.headerTopHighlight];

  self.headerBottomBorder = [[[NSView alloc] initWithFrame:NSMakeRect(0, 0, w, 1)] autorelease];
  self.headerBottomBorder.autoresizingMask = NSViewWidthSizable | NSViewMaxYMargin;
  self.headerBottomBorder.wantsLayer = YES;
  self.headerBottomBorder.layer.backgroundColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.08].CGColor;
  [self.headerBar addSubview:self.headerBottomBorder];

  self.brandIconView = [[[NSImageView alloc] initWithFrame:NSMakeRect(10, 12, 16, 16)] autorelease];
  self.brandIconView.imageScaling = NSImageScaleProportionallyUpOrDown;
  self.brandIconView.image = [self headerBrandImageForUnbranded:self.unbrandedPref];
  self.brandIconView.contentTintColor = self.unbrandedPref ? cuPreviewColor(0xED, 0xF1, 0xF7, 0.88) : nil;
  [self.headerBar addSubview:self.brandIconView];

  self.statusDot = [[[NSView alloc] initWithFrame:NSMakeRect(32, 17, 7, 7)] autorelease];
  self.statusDot.wantsLayer = YES;
  self.statusDot.layer.cornerRadius = 3.5;
  self.statusDot.layer.backgroundColor = cuPreviewColor(0x7F, 0xDF, 0xC8, 1.0).CGColor;
  [self.headerBar addSubview:self.statusDot];

  self.titleLabel = [NSTextField labelWithString:self.unbrandedPref ? @"Computer Use" : @"Codewhale"];
  self.titleLabel.font = [NSFont systemFontOfSize:12 weight:NSFontWeightSemibold];
  self.titleLabel.textColor = cuPreviewColor(0xED, 0xF1, 0xF7, 1.0);
  self.titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  self.titleLabel.frame = NSMakeRect(45, 20, MAX(60, w - 220), 15);
  self.titleLabel.autoresizingMask = NSViewWidthSizable;
  [self.headerBar addSubview:self.titleLabel];

  self.subtitleLabel = [NSTextField labelWithString:@"Isolated"];
  self.subtitleLabel.font = [NSFont systemFontOfSize:10.5 weight:NSFontWeightMedium];
  self.subtitleLabel.textColor = cuPreviewColor(0x7F, 0xDF, 0xC8, 0.95);
  self.subtitleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
  self.subtitleLabel.frame = NSMakeRect(45, 5, MAX(60, w - 220), 14);
  self.subtitleLabel.autoresizingMask = NSViewWidthSizable;
  [self.headerBar addSubview:self.subtitleLabel];

  self.hideButton = [self headerButtonWithSymbol:@"chevron.down" tip:@"Hide mini view (agent keeps running)" tint:cuPreviewColor(0xB2, 0xBF, 0xCD, 0.92) action:@selector(hidePressed:)];
  self.hideButton.frame = NSMakeRect(w - 34, 8, 26, 24);
  self.hideButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.hideButton];

  self.stopButton = [[[CUContainerActionButton alloc] initWithFrame:NSMakeRect(w - 102, 8, 62, 24)] autorelease];
  self.stopButton.bordered = NO;
  self.stopButton.image = [NSImage imageWithSystemSymbolName:@"stop.fill" accessibilityDescription:@"Stop computer use"];
  self.stopButton.imagePosition = NSImageLeft;
  self.stopButton.imageHugsTitle = YES;
  self.stopButton.contentTintColor = cuPreviewColor(0xF4, 0xA8, 0xA0, 1.0);
  self.stopButton.attributedTitle = [[[NSAttributedString alloc] initWithString:@" Stop" attributes:@{
    NSFontAttributeName: [NSFont systemFontOfSize:11.5 weight:NSFontWeightSemibold],
    NSForegroundColorAttributeName: cuPreviewColor(0xF4, 0xA8, 0xA0, 1.0),
  }] autorelease];
  self.stopButton.toolTip = @"Stop computer use";
  self.stopButton.accessibilityLabel = @"Stop computer use";
  self.stopButton.target = self;
  self.stopButton.action = @selector(stopPressed:);
  self.stopButton.wantsLayer = YES;
  self.stopButton.layer.cornerRadius = 12;
  self.stopButton.layer.backgroundColor = cuPreviewColor(0xF4, 0xA8, 0xA0, 0.16).CGColor;
  self.stopButton.layer.borderWidth = 1.0;
  self.stopButton.layer.borderColor = cuPreviewColor(0xF4, 0xA8, 0xA0, 0.45).CGColor;
  self.stopButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.stopButton];

  self.pauseButton = [self headerButtonWithSymbol:@"pause.fill" tip:@"Pause computer use" tint:cuPreviewColor(0xED, 0xF1, 0xF7, 0.95) action:@selector(pausePressed:)];
  self.pauseButton.frame = NSMakeRect(w - 134, 8, 26, 24);
  self.pauseButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.pauseButton];

  self.returnButton = [self headerButtonWithSymbol:@"arrow.up.left.and.arrow.down.right" tip:@"Open app on your screen" tint:cuPreviewColor(0x7F, 0xDF, 0xC8, 1.0) action:@selector(returnWindowPressed:)];
  self.returnButton.frame = NSMakeRect(w - 166, 8, 26, 24);
  self.returnButton.autoresizingMask = NSViewMinXMargin;
  [self.headerBar addSubview:self.returnButton];

  self.videoView = [[[CUContainerVideoView alloc] initWithFrame:NSMakeRect(0, 0, w, h - barH)] autorelease];
  self.videoView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.videoView.reduceMotionOverride = self.reduceMotionPref;
  [self.videoView setUnbrandedMode:self.unbrandedPref];
  __block CUContainerPreviewController *weakSelf = self;
  self.videoView.onClickZoom = ^{ [weakSelf focusCurrentSession]; };
  [root addSubview:self.videoView];
  self.renderedHeader = nil;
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
  NSDictionary *settings = [state[@"settings"] isKindOfClass:NSDictionary.class] ? state[@"settings"] : nil;
  BOOL containerModeOff = settings && [settings[@"containerMode"] isKindOfClass:NSString.class] && [settings[@"containerMode"] isEqual:@"off"];
  BOOL nextAutoShow = settings ? cuNumberBool(settings[@"autoShowPreview"]) : NO;
  BOOL nextReduce = settings ? cuNumberBool(settings[@"reduceMotion"]) : NO;
  BOOL nextUnbranded = cuStateUnbranded(state);
  BOOL prevAutoShow = self.autoShowPreviewPref;
  BOOL settingsInitialized = self.hasAppliedSettings;
  self.autoShowPreviewPref = nextAutoShow;
  self.reduceMotionPref = nextReduce;
  self.unbrandedPref = nextUnbranded;
  self.hasAppliedSettings = YES;
  if(self.videoView) {
    self.videoView.reduceMotionOverride = nextReduce;
    [self.videoView setUnbrandedMode:nextUnbranded];
  }
  if(containerModeOff) {
    [self invalidate];
    return NO;
  }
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
    self.userHidden = !self.autoShowPreviewPref;
  } else if(settingsInitialized && nextAutoShow != prevAutoShow) {
    if(nextAutoShow) {
      self.userHidden = NO;
    } else {
      [self hideContainer];
    }
  }
  if(!self.panel) [self buildPanel];
  NSDictionary *target = selected[@"target"];
  NSString *name = [target[@"name"] isKindOfClass:NSString.class] ? target[@"name"] : @"Application";
  BOOL paused = [state[@"mode"] isEqual:@"paused"];
  BOOL parked = cuNumberBool(target[@"parked"]);
  BOOL foreground = [selected[@"mode"] isEqual:@"foreground"];
  BOOL pending = cuNumberBool(state[@"cleanupPending"]);
  NSDictionary *headerKey = @{ @"name": name, @"paused": @(paused), @"parked": @(parked), @"foreground": @(foreground), @"pending": @(pending), @"unbranded": @(nextUnbranded) };
  if(![self.renderedHeader isEqual:headerKey]) {
    self.renderedHeader = headerKey;
    self.panel.title = nextUnbranded ? @"App Container" : @"Codewhale Container";
    self.brandIconView.image = [self headerBrandImageForUnbranded:nextUnbranded];
    self.brandIconView.contentTintColor = nextUnbranded ? cuPreviewColor(0xED, 0xF1, 0xF7, 0.88) : nil;
    self.titleLabel.stringValue = name;
    self.subtitleLabel.stringValue = paused ? @"Paused" : (parked ? @"Virtual container" : (foreground ? @"Foreground" : @"Background"));
    self.subtitleLabel.textColor = paused ? cuPreviewColor(0xF0, 0xBE, 0x82, 0.95) : (foreground ? cuPreviewColor(0xF0, 0xBE, 0x82, 0.95) : cuPreviewColor(0x7F, 0xDF, 0xC8, 0.95));
    self.statusDot.layer.backgroundColor = (paused || foreground ? cuPreviewColor(0xF0, 0xBE, 0x82, 1.0) : cuPreviewColor(0x7F, 0xDF, 0xC8, 1.0)).CGColor;
    self.panel.contentView.layer.borderColor = (paused ? cuPreviewColor(0xF0, 0xBE, 0x82, 0.42) : [NSColor colorWithCalibratedWhite:1.0 alpha:0.14]).CGColor;
    self.returnButton.hidden = NO;
    self.returnButton.enabled = !pending;
    NSString *toggleTip = parked ? [NSString stringWithFormat:@"Open %@ on your screen", name] : [NSString stringWithFormat:@"Send %@ to background", name];
    NSImage *toggleImg = parked
      ? [NSImage imageWithSystemSymbolName:@"arrow.up.left.and.arrow.down.right" accessibilityDescription:toggleTip]
      : ([NSImage imageWithSystemSymbolName:@"pip.enter" accessibilityDescription:toggleTip] ?: [NSImage imageWithSystemSymbolName:@"arrow.down.right.and.arrow.up.left" accessibilityDescription:toggleTip]);
    self.returnButton.image = toggleImg;
    self.returnButton.contentTintColor = parked ? cuPreviewColor(0x7F, 0xDF, 0xC8, 1.0) : cuPreviewColor(0x94, 0xBE, 0xFF, 1.0);
    self.returnButton.toolTip = toggleTip;
    self.returnButton.accessibilityLabel = toggleTip;
    self.pauseButton.enabled = !pending;
    self.stopButton.enabled = !pending;
    self.pauseButton.image = [NSImage imageWithSystemSymbolName:(paused ? @"play.fill" : @"pause.fill") accessibilityDescription:(paused ? @"Resume computer use" : @"Pause computer use")];
    self.pauseButton.toolTip = paused ? @"Resume computer use" : @"Pause computer use";
    self.pauseButton.accessibilityLabel = paused ? @"Resume computer use" : @"Pause computer use";
    [self.videoView setHoverHintText:parked
      ? [NSString stringWithFormat:@"Click to open %@ on your screen", name]
      : [NSString stringWithFormat:@"Click to bring %@ to front", name]];
  }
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
  BOOL hasFrom = NO;
  CGFloat fromNx = 0, fromNy = 0;
  if([data[@"from_x"] isKindOfClass:NSNumber.class] && [data[@"from_y"] isKindOfClass:NSNumber.class]) {
    double fx = [data[@"from_x"] doubleValue], fy = [data[@"from_y"] doubleValue];
    if(isfinite(fx) && isfinite(fy)) {
      fromNx = MIN(1.0, MAX(0.0, (fx - f.origin.x) / f.size.width));
      fromNy = MIN(1.0, MAX(0.0, (fy - f.origin.y) / f.size.height));
      hasFrom = YES;
    }
  }
  NSInteger clicks = [data[@"clicks"] isKindOfClass:NSNumber.class] ? [data[@"clicks"] integerValue] : (cuNumberBool(data[@"click"]) ? 1 : 0);
  NSString *kind = [data[@"kind"] isKindOfClass:NSString.class] ? data[@"kind"] : nil;
  double scrollDx = cuNumberDouble(data[@"scroll_dx"], 0.0);
  double scrollDy = cuNumberDouble(data[@"scroll_dy"], 0.0);
  [self.videoView showCursorAtNormX:nx normY:ny click:cuNumberBool(data[@"click"]) clicks:clicks kind:kind hasFrom:hasFrom fromNormX:fromNx fromNormY:fromNy scrollDx:scrollDx scrollDy:scrollDy];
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
  [self.videoView hideCursor];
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
- (void)focusCurrentSession {
  NSString *sid = [self.session[@"sessionId"] isKindOfClass:NSString.class] ? self.session[@"sessionId"] : nil;
  if(sid.length) cuSendJSON(@{ @"command": @"focus_session", @"sessionId": sid });
}
- (void)returnWindowPressed:(id)sender {
  NSString *sid = [self.session[@"sessionId"] isKindOfClass:NSString.class] ? self.session[@"sessionId"] : nil;
  if(!sid.length) return;
  NSDictionary *target = [self.session[@"target"] isKindOfClass:NSDictionary.class] ? self.session[@"target"] : nil;
  BOOL parked = cuNumberBool(target[@"parked"]);
  cuSendJSON(@{ @"command": parked ? @"focus_session" : @"park_session", @"sessionId": sid });
}
- (void)invalidate {
  [self stopStream];
  [self.panel orderOut:nil];
  [self setPanelVisibleAtomic:NO];
  self.session = nil;
  self.renderedHeader = nil;
}
- (void)dealloc {
  _panel.delegate = nil;
  _videoView.onClickZoom = nil;
  [self invalidate];
  if(_sampleQueue) dispatch_release(_sampleQueue);
  [_retryTimer release];
  [_stream release];
  [_streamConfig release];
  [_session release];
  [_panel release];
  [_headerBar release];
  [_headerTopHighlight release];
  [_headerBottomBorder release];
  [_brandIconView release];
  [_statusDot release];
  [_titleLabel release];
  [_subtitleLabel release];
  [_returnButton release];
  [_pauseButton release];
  [_stopButton release];
  [_hideButton release];
  [_videoView release];
  [_state release];
  [_renderedHeader release];
  [_dismissedSessionId release];
  [_revokedSessionIds release];
  [_onStateChange release];
  [super dealloc];
}
@end
