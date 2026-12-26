#import <Cocoa/Cocoa.h>
@interface Controller:NSObject<NSApplicationDelegate, NSWindowDelegate>
@property(strong) NSTask *task;
@property(strong) NSWindow *window;
@property(strong) NSTextField *status;
@property(strong) NSButton *open;
@property(strong) NSURL *url;
@end
@implementation Controller
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,470,210) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
    self.window.title=@"办公搭子 4.0";
    self.window.releasedWhenClosed=NO;
    NSTextField *title=[NSTextField labelWithString:@"办公搭子"];
    title.font=[NSFont boldSystemFontOfSize:25];
    title.frame=NSMakeRect(28,142,410,36);
    self.status=[NSTextField wrappingLabelWithString:@"正在启动本地工作台…"];
    self.status.frame=NSMakeRect(30,70,410,62);
    self.open=[NSButton buttonWithTitle:@"打开工作台" target:self action:@selector(show:)];
    self.open.frame=NSMakeRect(275,22,155,38);
    self.open.enabled=NO;
    NSButton *quit=[NSButton buttonWithTitle:@"退出并停止服务" target:NSApp action:@selector(terminate:)];
    quit.frame=NSMakeRect(28,22,170,38);
    for(NSView *view in @[title,self.status,self.open,quit])[self.window.contentView addSubview:view];
    [self.window center];[self.window makeKeyAndOrderFront:nil];[NSApp activateIgnoringOtherApps:YES];
    NSURL *base=NSBundle.mainBundle.resourceURL;
    self.task=[NSTask new];
    self.task.executableURL=[base URLByAppendingPathComponent:@"runtime/node"];
    self.task.currentDirectoryURL=base;
    self.task.arguments=@[@"scripts/dazi.mjs",@"desk",[NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/OfficeDazi/Workspace"]];
    self.task.environment=@{@"HOME":NSHomeDirectory(),@"PATH":@"/usr/bin:/bin:/usr/sbin:/sbin",@"TMPDIR":NSTemporaryDirectory(),@"LANG":@"en_US.UTF-8",@"DAZI_PYTHON":[base URLByAppendingPathComponent:@"runtime/python/bin/python3"].path};
    NSPipe *pipe=[NSPipe pipe];
    self.task.standardOutput=pipe;
    __weak Controller *weak=self;
    pipe.fileHandleForReading.readabilityHandler=^(NSFileHandle *handle){
        NSData *d=handle.availableData;
        if(!d.length){handle.readabilityHandler=nil;return;}
        NSString *text=[[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
        dispatch_async(dispatch_get_main_queue(),^{
            for(NSString *line in [text componentsSeparatedByString:@"\n"])if([line hasPrefix:@"http://127.0.0.1:"]){
                weak.url=[NSURL URLWithString:line];weak.open.enabled=YES;
                weak.status.stringValue=@"工作台已在本机运行。关闭浏览器后可从这里重新打开。保持本窗口开启，定时计划才会运行。";
                [weak show:nil];
            }
        });
    };
    self.task.terminationHandler=^(NSTask *t){dispatch_async(dispatch_get_main_queue(),^{
        weak.open.enabled=NO;
        weak.status.stringValue=@"本地服务已停止。请检查应用是否完整，退出后重新打开。";
    });};
    if(![self.task launchAndReturnError:NULL])self.status.stringValue=@"启动失败，请将应用复制到应用程序文件夹后重试。";
}
- (void)show:(id)sender {if(self.url)[NSWorkspace.sharedWorkspace openURL:self.url];}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)app{return YES;}
- (void)applicationWillTerminate:(NSNotification*)note{if(self.task.running)[self.task terminate];}
@end
int main(){@autoreleasepool{
    NSApplication *app=NSApplication.sharedApplication;
    Controller *delegate=[Controller new];
    app.delegate=delegate;[app setActivationPolicy:NSApplicationActivationPolicyRegular];[app run];
}return 0;}
