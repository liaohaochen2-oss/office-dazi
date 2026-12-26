#import <Foundation/Foundation.h>
#import <Vision/Vision.h>

// Local Vision OCR. Join neighbouring boxes from the same baseline.
static NSDictionary *recognize(NSString *file) {
    VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    request.usesCPUOnly = YES;
    request.recognitionLanguages = @[@"zh-Hans", @"zh-Hant", @"en-US"];
    request.usesLanguageCorrection = NO;
    NSURL *url = [NSURL fileURLWithPath:file];
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithURL:url options:@{}];
    NSError *err = nil;
    if (![handler performRequests:@[request] error:&err])
        return @{@"error": err.localizedDescription ?: @"系统无法识别图像"};
    NSArray *boxes = [request.results sortedArrayUsingComparator:^NSComparisonResult(VNRecognizedTextObservation *a, VNRecognizedTextObservation *b) {
        return [@(CGRectGetMidY(b.boundingBox)) compare:@(CGRectGetMidY(a.boundingBox))];
    }];
    NSMutableArray *rows = [NSMutableArray new], *lines = [NSMutableArray new];
    for (VNRecognizedTextObservation *box in boxes) {
        VNRecognizedTextObservation *first = [rows.lastObject firstObject];
        CGRect rect = box.boundingBox;
        if (!first || fabs(CGRectGetMidY(first.boundingBox)-CGRectGetMidY(rect)) > 0.46 * MIN(first.boundingBox.size.height, rect.size.height))
            [rows addObject:[NSMutableArray new]];
        [rows.lastObject addObject:box];
    }
    for (NSMutableArray *row in rows) {
        [row sortUsingComparator:^NSComparisonResult(VNRecognizedTextObservation *a, VNRecognizedTextObservation *b) {
            return [@(a.boundingBox.origin.x) compare:@(b.boundingBox.origin.x)];
        }];
        NSMutableArray *line = [NSMutableArray new];
        for (VNRecognizedTextObservation *box in row)
            [line addObject:[box topCandidates:1].firstObject.string ?: @""];
        [lines addObject:[line componentsJoinedByString:@"  "]];
    }
    return @{@"text":[lines componentsJoinedByString:@"\n"]};
}

int main(int argc, const char *argv[]) {
    for(int i = 1; i < argc; ++i) @autoreleasepool {
        NSDictionary *result = recognize([NSString stringWithUTF8String:argv[i]]);
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        fwrite(json.bytes, 1, json.length, stdout);
        fputc('\n', stdout);
    }
}
