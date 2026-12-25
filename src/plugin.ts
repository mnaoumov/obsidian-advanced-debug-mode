import { OpenDemoVaultCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/open-demo-vault-command-handler';
import { OpenSettingsCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/open-settings-command-handler';
import { PluginSettingsTabComponent } from '@mnaoumov/obsidian-lib/components/plugin-settings-tab-component';
import { PluginDataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import { PluginBase } from '@mnaoumov/obsidian-lib/plugin/plugin';
import { PluginEventSourceImpl } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import { PluginRibbonIconRegistrar } from '@mnaoumov/obsidian-lib/ribbon-icon-registrar';
import { PluginViewRegistrar } from '@mnaoumov/obsidian-lib/view-registrar';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { getDebugController } from '@mnaoumov/typescript-lib/debug';
import {
  FileSystemAdapter,
  Notice
} from 'obsidian';

import {
  CancelStartupProfileCommandHandler,
  ProfileNextStartupCommandHandler,
  RecordCpuProfileCommandHandler,
  ShowLastCpuProfileCommandHandler,
  StopCpuProfileCommandHandler
} from './cpu-profile/cpu-profile-commands.ts';
import { CpuProfileComponent } from './cpu-profile/cpu-profile-component.ts';
import { DebugMode } from './debug-controls/debug-mode.ts';
import { DebugSwitchesComponent } from './debug-controls/debug-switches-component.ts';
import { EmulateMobileMode } from './debug-controls/emulate-mobile-mode.ts';
import { DevToolsComponent } from './dev-tools/dev-tools-component.ts';
import { NativeDevToolsComponent } from './dev-tools/native-dev-tools-component.ts';
import { DEV_TOOLS_PANELS } from './dev-tools/native-dev-tools.ts';
import { OpenDevToolsOnPanelCommandHandler } from './dev-tools/open-dev-tools-on-panel-command.ts';
import { ToggleDevToolsButtonCommandHandler } from './dev-tools/toggle-dev-tools-button-command.ts';
import { LogsComponent } from './diagnostics/logs-component.ts';
import { OpenLogsFolderCommandHandler } from './diagnostics/open-logs-folder-command.ts';
import { FreezeMonitorComponent } from './freeze-monitor/freeze-monitor-component.ts';
import { ShowFreezeHistoryCommandHandler } from './freeze-monitor/show-freeze-history-command.ts';
import { FreezeProfilerComponent } from './freeze-profiler/freeze-profiler-component.ts';
import { ShowFreezeProfileCommandHandler } from './freeze-profiler/show-freeze-profile-command.ts';
import { ErrorStackTraceLimitComponent } from './long-stack-traces/error-stack-trace-limit-component.ts';
import { LongStackTracesComponent } from './long-stack-traces/long-stack-traces-component.ts';
import {
  ForceGarbageCollectionCommandHandler,
  ShowMemoryHistoryCommandHandler,
  TakeHeapSnapshotCommandHandler,
  WriteAllocationProfileCommandHandler
} from './memory/memory-commands.ts';
import { MemoryMonitorComponent } from './memory/memory-monitor-component.ts';
import { NoticeLoggerComponent } from './notices/notice-logger-component.ts';
import { AbortSharedOperationCommandHandler } from './operations/abort-shared-operation-command.ts';
import { LongRunningTasksComponent } from './operations/long-running-tasks-component.ts';
import { CopyPerformanceReportCommandHandler } from './performance-report/copy-performance-report-command.ts';
import { OpenPluginDebugMessagesViewCommandHandler } from './plugin-debug-messages/open-plugin-debug-messages-view-command.ts';
import {
  openPluginDebugMessagesView,
  PLUGIN_DEBUG_MESSAGES_VIEW_TYPE,
  PluginDebugMessagesView
} from './plugin-debug-messages/plugin-debug-messages-view.ts';
import { PluginDebugMessages } from './plugin-debug-messages/plugin-debug-messages.ts';
import { TogglePluginDebugMessagesCommandHandler } from './plugin-debug-messages/toggle-plugin-debug-messages-command.ts';
import { PluginLoadDelaysComponent } from './plugin-load-delays/plugin-load-delays-component.ts';
import { PluginLoadTimesComponent } from './plugin-load-times/plugin-load-times-component.ts';
import { PluginLoadTimes } from './plugin-load-times/plugin-load-times.ts';
import { ShowPluginLoadTimesCommandHandler } from './plugin-load-times/show-plugin-load-times-command.ts';
import { PluginSettingsComponent } from './settings/plugin-settings-component.ts';
import { PluginSettingsTab } from './settings/plugin-settings-tab.ts';
import { StallCaptureComponent } from './stall-capture/stall-capture-component.ts';
import {
  CancelStartupBisectCommandHandler,
  ShowStartupBisectResultCommandHandler,
  StartStartupBisectCommandHandler
} from './startup-bisect/startup-bisect-commands.ts';
import { StartupBisectComponent } from './startup-bisect/startup-bisect-component.ts';

const GITHUB_REPO = 'mnaoumov/obsidian-advanced-debug-mode';

export class Plugin extends PluginBase {
  protected override getGitHubRepo(): string {
    return GITHUB_REPO;
  }

  protected override async onloadImpl(): Promise<void> {
    const pluginSettingsComponent = this.addChild(
      new PluginSettingsComponent({
        dataHandler: new PluginDataHandler(this),
        pluginEventSource: new PluginEventSourceImpl(this)
      })
    );
    this.pluginSettingsComponent = pluginSettingsComponent;
    // A child is loaded as it is added, so the settings' async load tail runs in parallel with the components added below instead of before them. Those components read the settings in their synchronous `onload` and only re-read them on a later `loadSettings`/`saveSettings` event, never on the initial load, so without this wait they wire themselves up from the defaults for the whole session — a stored `shouldIncludeAsyncLongStackTraces: true` would be read as its default `false`.
    await pluginSettingsComponent.loadWithPromises();

    const logsComponent = this.addChild(
      new LogsComponent({
        app: this.app,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );

    // Added before anything else that can take time: Obsidian awaits this `onload` before loading the next plugin, so
    // the startup CPU profile is recording, and the patch below is in place, for every plugin after this one.
    const pluginLoadTimes = new PluginLoadTimes();
    const cpuProfileComponent = this.addChild(
      new CpuProfileComponent({
        app: this.app,
        logsComponent,
        pluginLoadTimes,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );
    await cpuProfileComponent.startStartupProfile();

    this.addChild(
      new PluginLoadDelaysComponent({
        app: this.app,
        pluginId: this.manifest.id,
        pluginLoadTimes,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );
    const pluginLoadTimesComponent = this.addChild(
      new PluginLoadTimesComponent({
        app: this.app,
        logsComponent,
        pluginId: this.manifest.id,
        pluginLoadTimes,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );

    const startupBisectComponent = this.addChild(
      new StartupBisectComponent({
        app: this.app,
        pluginId: this.manifest.id,
        pluginLoadTimes,
        pluginNoticeComponent: this.pluginNoticeComponent
      })
    );

    // Also early, so the notices of the plugins loaded after this one are logged too.
    this.addChild(
      new NoticeLoggerComponent({
        noticePrototype: Notice.prototype,
        pluginId: this.manifest.id,
        plugins: this.app.plugins
      })
    );

    this.addChild(
      new DebugSwitchesComponent({
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );

    const debugController = getDebugController();
    const pluginDebugMessages = new PluginDebugMessages({
      app: this.app,
      debugController
    });

    new PluginViewRegistrar(this).registerView({
      type: PLUGIN_DEBUG_MESSAGES_VIEW_TYPE,
      viewCreator: (leaf) => new PluginDebugMessagesView({ leaf, pluginDebugMessages })
    });
    new PluginRibbonIconRegistrar(this).addRibbonIcon({
      callback: () => {
        invokeAsyncSafely(() => openPluginDebugMessagesView(this.app));
      },
      icon: 'bug',
      title: 'Open plugin debug messages'
    });

    const pluginSettingsTab = new PluginSettingsTab({
      debugController,
      debugMode: new DebugMode(this.app),
      emulateMobileMode: new EmulateMobileMode(this.app),
      logsComponent,
      openPluginDebugMessagesView: (): Promise<void> => openPluginDebugMessagesView(this.app),
      plugin: this,
      pluginDebugMessages,
      pluginNoticeComponent: this.pluginNoticeComponent,
      pluginSettingsComponent
    });
    this.addChild(
      new PluginSettingsTabComponent({
        commandHandlerComponent: this.commandHandlerComponent,
        gitHubRepo: GITHUB_REPO,
        plugin: this,
        pluginSettingsTab
      })
    );

    const devToolsComponent = this.addChild(new DevToolsComponent());
    const nativeDevToolsComponent = this.addChild(
      new NativeDevToolsComponent({
        app: this.app,
        mainWindow: window,
        pluginSettingsComponent
      })
    );

    const memoryMonitorComponent = this.addChild(
      new MemoryMonitorComponent({
        addStatusBarItem: this.addStatusBarItem.bind(this),
        app: this.app,
        logsComponent,
        pluginId: this.manifest.id,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      })
    );

    const freezeMonitorComponent = this.addChild(
      new FreezeMonitorComponent({
        addStatusBarItem: this.addStatusBarItem.bind(this),
        app: this.app,
        createFreezeProfiler: (host): FreezeProfilerComponent =>
          new FreezeProfilerComponent({
            app: this.app,
            host,
            logsComponent,
            pluginId: this.manifest.id,
            pluginNoticeComponent: this.pluginNoticeComponent,
            pluginSettingsComponent
          }),
        logsComponent,
        pluginSettingsComponent
      })
    );

    this.addChild(
      new StallCaptureComponent({
        logsComponent,
        pluginId: this.manifest.id,
        pluginSettingsComponent
      })
    );

    await this.commandHandlerComponent.registerCommandHandlers(() => [
      new OpenSettingsCommandHandler({
        app: this.app,
        settingTab: pluginSettingsTab
      }),
      new ToggleDevToolsButtonCommandHandler(devToolsComponent),
      ...DEV_TOOLS_PANELS.map((panel) => new OpenDevToolsOnPanelCommandHandler(nativeDevToolsComponent, panel)),
      new AbortSharedOperationCommandHandler(this.pluginNoticeComponent),
      new TogglePluginDebugMessagesCommandHandler({
        app: this.app,
        pluginDebugMessages,
        pluginNoticeComponent: this.pluginNoticeComponent
      }),
      new OpenPluginDebugMessagesViewCommandHandler(this.app),
      new TakeHeapSnapshotCommandHandler(memoryMonitorComponent),
      new WriteAllocationProfileCommandHandler(memoryMonitorComponent),
      new ShowMemoryHistoryCommandHandler(memoryMonitorComponent),
      new ForceGarbageCollectionCommandHandler(memoryMonitorComponent),
      new ShowPluginLoadTimesCommandHandler(pluginLoadTimesComponent),
      new ShowFreezeHistoryCommandHandler(freezeMonitorComponent),
      new ShowFreezeProfileCommandHandler(freezeMonitorComponent),
      new RecordCpuProfileCommandHandler(cpuProfileComponent),
      new StopCpuProfileCommandHandler(cpuProfileComponent),
      new ShowLastCpuProfileCommandHandler(cpuProfileComponent),
      new ProfileNextStartupCommandHandler(cpuProfileComponent),
      new CancelStartupProfileCommandHandler(cpuProfileComponent),
      new StartStartupBisectCommandHandler(startupBisectComponent),
      new CancelStartupBisectCommandHandler(startupBisectComponent),
      new ShowStartupBisectResultCommandHandler(startupBisectComponent),
      new OpenLogsFolderCommandHandler(logsComponent),
      new CopyPerformanceReportCommandHandler({
        app: this.app,
        freezeMonitorComponent,
        memoryMonitorComponent,
        pluginId: this.manifest.id,
        pluginLoadTimesComponent,
        pluginName: this.manifest.name,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginSettingsComponent
      }),
      new OpenDemoVaultCommandHandler({
        app: this.app,
        pluginId: this.manifest.id,
        pluginNoticeComponent: this.pluginNoticeComponent,
        pluginVersion: this.manifest.version
      })
    ]);

    // LongRunningTasksComponent patches `queue` and `thingsHappening`, which only the desktop
    // FileSystemAdapter has, so it is added only where that adapter is the real one. While the component
    // was constructed and then dropped the unchecked cast never mattered; now that it is actually added
    // and loaded, letting it patch Android's CapacitorAdapter leaves the vault broken and Obsidian never
    // reaches layout-ready — the plugin does not finish loading at all.
    const { adapter } = this.app.vault;
    if (adapter instanceof FileSystemAdapter) {
      this.addChild(
        new LongRunningTasksComponent({
          fileSystemAdapter: adapter,
          pluginSettingsComponent
        })
      );
    }

    this.addChild(new ErrorStackTraceLimitComponent());

    this.addChild(
      new LongStackTracesComponent({
        app: this.app,
        onHeapCaptureGuardChange: (message): void => {
          memoryMonitorComponent.getDesktopComponent()?.recordEvent(message);
        },
        pluginId: this.manifest.id,
        pluginSettingsComponent
      })
    );
  }
}
