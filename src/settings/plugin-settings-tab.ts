import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { PluginSettingsTabBaseConstructorParams } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';
import type { DebugController } from '@mnaoumov/typescript-lib/debug-controller';
import type {
  SettingDefinitionGroup,
  SettingDefinitionItem,
  TextAreaComponent,
  ToggleComponent
} from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { PluginSettingsTabBase } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { getDebugSwitches } from '@mnaoumov/typescript-lib/debug-switches';
import { Platform } from 'obsidian';

import type { DebugMode } from '../debug-controls/debug-mode.ts';
import type { EmulateMobileMode } from '../debug-controls/emulate-mobile-mode.ts';
import type { LogsComponent } from '../diagnostics/logs-component.ts';
import type { PluginDebugMessages } from '../plugin-debug-messages/plugin-debug-messages.ts';
import type { PluginSettings } from './plugin-settings.ts';

import {
  DEV_TOOLS_PANELS,
  DevToolsPanel
} from '../dev-tools/native-dev-tools.ts';
import { abortSharedOperation } from '../operations/abort-shared-operation.ts';
import {
  formatPluginLoadDelays,
  parsePluginLoadDelays
} from '../plugin-load-delays/plugin-load-delays.ts';
import {
  FailedQueuedOperationLogLevel,
  PluginLoadDelayMode,
  PluginLoadDelayPosition
} from './plugin-settings.ts';

interface PluginSettingsTabConstructorParams extends PluginSettingsTabBaseConstructorParams<PluginSettings> {
  readonly debugController: DebugController;
  readonly debugMode: DebugMode;
  readonly emulateMobileMode: EmulateMobileMode;
  readonly logsComponent: LogsComponent;
  readonly openPluginDebugMessagesView: () => Promise<void>;
  readonly pluginDebugMessages: PluginDebugMessages;
  readonly pluginNoticeComponent: PluginNoticeComponent;
}

export class PluginSettingsTab extends PluginSettingsTabBase<PluginSettings> {
  private readonly debugController: DebugController;
  private readonly debugMode: DebugMode;
  private debugNamespacesTextArea: null | TextAreaComponent = null;
  private readonly emulateMobileMode: EmulateMobileMode;
  private isRefreshScheduled = false;
  private isSyncingPluginDebugMessageToggles = false;
  private readonly logsComponent: LogsComponent;
  private readonly openPluginDebugMessagesView: () => Promise<void>;
  private readonly pluginDebugMessages: PluginDebugMessages;
  private readonly pluginDebugMessageToggles = new Map<string, ToggleComponent>();
  private readonly pluginNoticeComponent: PluginNoticeComponent;

  public constructor(params: PluginSettingsTabConstructorParams) {
    super(params);
    this.debugController = params.debugController;
    this.debugMode = params.debugMode;
    this.emulateMobileMode = params.emulateMobileMode;
    this.logsComponent = params.logsComponent;
    this.openPluginDebugMessagesView = params.openPluginDebugMessagesView;
    this.pluginDebugMessages = params.pluginDebugMessages;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
  }

  protected override getSettingDefinitionItems(): SettingDefinitionItem[] {
    return [
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Enable/disable Obsidian debug mode.');
          f.createEl('br');
          f.appendText('When enabled, inline source maps will not be stripped from loaded plugins.');
          f.createEl('br');
          f.appendText('⚠️ This setting change will reload the app.');
        }),
        name: 'Obsidian debug mode',
        render: (setting) => {
          setting.addToggle((toggle) => {
            toggle
              .setValue(this.debugMode.isDebugMode())
              .onChange((value) => {
                this.debugMode.toggleDebugMode(value);
              });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Enable/disable emulating mobile mode ');

          f.createEl('strong', { text: '(Desktop only)' });
          f.appendText('.');
          f.createEl('br');
          f.appendText('⚠️ This setting change will reload the app.');
        }),
        /* v8 ignore next -- Platform.isMobile is always false in unit tests (jsdom). */
        disabled: () => Platform.isMobile && !this.emulateMobileMode.isEmulateMobileMode(),
        name: 'Desktop: Emulate mobile mode',
        render: (setting) => {
          setting.addToggle((toggle) => {
            toggle
              .setValue(this.emulateMobileMode.isEmulateMobileMode())
              .onChange((value) => {
                this.emulateMobileMode.toggleEmulateMobileMode(value);
              });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Configure the debug namespaces.');
          f.createEl('br');
          f.appendText('Add each namespace on a new line.');
          f.createEl('br');
          f.appendText('To disable a namespace, prefix it with a dash: ');
          appendCodeBlock(f, '-foo:bar:*');
          f.createEl('br');
          f.appendText('Usually the setting is applied immediately, but for some plugins it works only after reloading the app.');
          f.createEl('br');
          f.appendText('For more information, see the ');
          f.createEl('a', {
            href: 'https://mnaoumov.dev/obsidian-lib/guides/debugging/'
          }).appendText('documentation');
        }),
        name: 'Debug namespaces',
        render: (setting) => {
          setting.addTextArea((textArea) => {
            textArea
              .setValue(this.debugController.get().join('\n'))
              .onChange((value) => {
                const namespaces = value.split('\n');
                this.debugController.set(namespaces);
                this.syncPluginDebugMessageToggles();
              });

            textArea.inputEl.addClass('debug-namespaces-setting-control');
            this.debugNamespacesTextArea = textArea;
          });
        }
      }),
      this.settingEx({
        desc: 'Whether to include long stack traces to the JavaScript Error objects.',
        name: 'Include long stack traces',
        render: (setting) => {
          setting.addToggle((toggle) => {
            this.bind({
              onChanged: () => {
                // Two rows below only read this value through their `disabled` predicate, so Obsidian
                // re-evaluates them in place instead of re-rendering the tab.
                this.refreshDomState();
              },
              propertyName: 'shouldIncludeLongStackTraces',
              valueComponent: toggle
            });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Whether to include long stack traces to the JavaScript Error objects from the async operations ');

          f.createEl('strong', { text: '(Desktop only)' });
          f.appendText('.');
        }),
        disabled: () => !this.pluginSettingsComponent.settings.shouldIncludeLongStackTraces || Platform.isMobile,
        name: 'Desktop: Include async long stack traces',
        render: (setting) => {
          setting.addToggle((toggle) => {
            this.bind({
              propertyName: 'shouldIncludeAsyncLongStackTraces',
              valueComponent: toggle
            });
          });
        }
      }),
      this.settingEx({
        desc: 'Whether to include internal stack frames to the JavaScript Error objects.',
        disabled: () => !this.pluginSettingsComponent.settings.shouldIncludeLongStackTraces,
        name: 'Include internal stack frames',
        render: (setting) => {
          setting.addToggle((toggle) => {
            this.bind({
              propertyName: 'shouldIncludeInternalStackFrames',
              valueComponent: toggle
            });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('The maximum number of stack frames to include in the error stack trace.');
          f.createEl('br');
          f.appendText('The higher the value, the more memory intensive the plugin will be.');
          f.createEl('br');
          f.appendText('Use 0 to disable the limit ');
          f.createEl('strong', { text: '(Not recommended)' });
          f.appendText('.');
        }),
        name: 'Stack trace limit',
        render: (setting) => {
          setting.addNumber((numberComponent) => {
            this.bind({
              propertyName: 'stackTraceLimit',
              valueComponent: numberComponent
            });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Whether to timeout long running tasks ');

          f.createEl('strong', { text: '(Desktop only)' });
          f.appendText('.');
          f.createEl('br');
          f.appendText('If enabled, long running tasks will be killed after 60 seconds (default Obsidian behavior).');
          f.createEl('br');
          f.appendText(
            'If disabled, long running tasks will not be killed. It is useful when some tasks fail due to timeout while you are staying on the breakpoint.'
          );
        }),
        disabled: () => Platform.isMobile,
        name: 'Desktop: Timeout long running tasks',
        render: (setting) => {
          setting.addToggle((toggle) => {
            this.bind({
              onChanged: () => {
                // Only the row below reads this value, through its `disabled` predicate.
                this.refreshDomState();
              },
              propertyName: 'shouldTimeoutLongRunningTasks',
              valueComponent: toggle
            });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Whether to include the details of timed out tasks in the console ');

          f.createEl('strong', { text: '(Desktop only)' });
          f.appendText('.');
        }),
        disabled: () => !this.pluginSettingsComponent.settings.shouldTimeoutLongRunningTasks || Platform.isMobile,
        name: 'Desktop: Include timed out tasks details',
        render: (setting) => {
          setting.addToggle((toggle) => {
            this.bind({
              propertyName: 'shouldIncludeTimedOutTasksDetails',
              valueComponent: toggle
            });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Log an error thrown by a queued file-system adapter operation ');

          f.createEl('strong', { text: '(Desktop only)' });
          f.appendText('.');
          f.createEl('br');
          f.appendText('The error still reaches the code that queued it, which usually handles it, so it is not logged by default.');
          f.createEl('br');
          appendCodeBlock(f, 'Debug');
          f.appendText(' logs under the ');
          appendCodeBlock(f, 'advanced-debug-mode:failed-queued-operations');
          f.appendText(' debug namespace, so they show only with this plugin\'s debug messages on and the console at the Verbose level.');
        }),
        disabled: () => Platform.isMobile,
        name: 'Desktop: Log failed queued file-system operations',
        render: (setting) => {
          setting.addDropdown((dropdown) => {
            dropdown.addOptions({
              /* eslint-disable perfectionist/sort-objects -- Need to keep order. */
              [FailedQueuedOperationLogLevel.Off]: 'Off',
              [FailedQueuedOperationLogLevel.Debug]: 'Debug',
              [FailedQueuedOperationLogLevel.Warning]: 'Warning',
              [FailedQueuedOperationLogLevel.Error]: 'Error'
              /* eslint-enable perfectionist/sort-objects -- Need to keep order. */
            });
            this.bind({ propertyName: 'failedQueuedOperationLogLevel', valueComponent: dropdown });
          });
        }
      }),
      this.settingEx({
        desc: createFragment((f) => {
          f.appendText('Cancels the long-running operation that is currently in flight.');
          f.createEl('br');
          f.appendText('⚠️ The abort is app-wide: it stops whichever plugin started the operation, not only this one.');
          f.createEl('br');
          f.appendText('Nothing reports back whether anything was listening — the shared signal keeps no registry of its observers.');
          f.createEl('br');
          f.appendText('The same is available as the ');
          appendCodeBlock(f, 'Advanced Debug Mode: Abort the running operation');
          f.appendText(' command, which can be bound to a hotkey.');
        }),
        name: 'Abort the running operation',
        render: (setting) => {
          setting.addButton((button) => {
            button
              .setButtonText('Abort')
              .setDestructive()
              .onClick(() => {
                abortSharedOperation(this.pluginNoticeComponent);
              });
          });
        }
      }),
      this.getDevToolsGroup(),
      this.getCpuProfileGroup(),
      this.getLoadOrderGroup(),
      this.getFreezeMonitorGroup(),
      this.getStallCaptureGroup(),
      this.getMemoryTroubleshootingGroup(),
      this.getLogsGroup(),
      this.getPluginLoadDelaysGroup(),
      this.getPluginLoadTimesGroup(),
      this.getPluginDebugMessagesGroup(),
      this.getDebugSwitchesGroup()
    ];
  }

  private getCpuProfileGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'CPU profile',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('How long ');
            appendCodeBlock(f, 'Record CPU profile');
            f.appendText(' records, in seconds, unless it is stopped early ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            f.appendText('The profile is saved to the logs folder, and the CPU time is summed per plugin.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: CPU profile duration',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'cpuProfileDurationInSeconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Record a CPU profile of the next startup, from the load of this plugin to layout ready, then turn this off again ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            f.appendText('This plugin loads first from then on, so every other plugin\'s load is in the profile. The startup is measured too, the profile is saved to the logs folder and linked from the startup history, and a notice names the busiest plugins. The same as ');
            appendCodeBlock(f, 'Profile the next startup');
            f.appendText('.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: Profile the next startup',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldProfileNextStartup', valueComponent: toggle });
            });
          }
        })
      ]
    });
  }

  private getDebugSwitchesGroup(): SettingDefinitionGroup {
    const debugSwitches = getDebugSwitches();
    const debugSwitchIds = getDebugSwitchIds();
    return this.settingGroupEx({
      heading: 'Debug switches',
      items: debugSwitches.map((debugSwitch) =>
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText(debugSwitch.description);
            f.createEl('br');
            f.appendText('Id: ');
            appendCodeBlock(f, debugSwitch.id);
            f.appendText(`, ${debugSwitch.isEnabledByDefault ? 'on' : 'off'} by default.`);
          }),
          name: debugSwitch.name,
          render: (setting) => {
            this.refreshIfChanged(debugSwitchIds, getDebugSwitchIds());
            setting.addToggle((toggle) => {
              toggle
                .setValue(debugSwitch.isEnabled())
                .onChange((value) => {
                  debugSwitch.setEnabled(value);
                });
            });
          }
        })
      )
    });
  }

  private getDevToolsGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'DevTools',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Open DevTools as soon as this plugin loads, and in each pop-out window as it opens, so a startup problem is in the console without reaching for the hotkey ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: Open DevTools on load',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldOpenDevToolsOnLoad', valueComponent: toggle });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('The panel DevTools opens on when this plugin opens it on load ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            appendCodeBlock(f, 'Last used');
            f.appendText(' leaves DevTools on the panel it showed last.');
            f.createEl('br');
            f.appendText('Each panel also has an ');
            appendCodeBlock(f, 'Advanced Debug Mode: Open DevTools on <panel>');
            f.appendText(' command.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: DevTools panel',
          render: (setting) => {
            setting.addDropdown((dropdown) => {
              dropdown.addOption(DevToolsPanel.Default, 'Last used');
              for (const panel of DEV_TOOLS_PANELS) {
                dropdown.addOption(panel, panel);
              }
              this.bind({ propertyName: 'devToolsPanel', valueComponent: dropdown });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Close DevTools in every window when this plugin unloads ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: Close DevTools on unload',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldCloseDevToolsOnUnload', valueComponent: toggle });
            });
          }
        })
      ]
    });
  }

  private getFreezeMonitorGroup(): SettingDefinitionGroup {
    const isOff = (): boolean => !this.pluginSettingsComponent.settings.shouldMonitorFreezes;
    return this.settingGroupEx({
      heading: 'Freeze monitor',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Record every frame or task that keeps Obsidian busy past the threshold, show the count and the longest in the status bar, and keep a history of them. Click the readout for the history.');
            f.createEl('br');
            f.appendText('Each freeze is attributed where Chromium names the script: Obsidian\'s own code, or a script URL. Chromium does not name plugin code, which shows as Not attributed, beside the last command; the freeze profiler below names it.');
            f.createEl('br');
            f.appendText('While the window is hidden, minimized or covered, Chromium reports nothing. On desktop a timer that runs only then records a freeze there, with the duration only.');
            f.createEl('br');
            f.appendText('⚠️ iOS reports no long frames or tasks, so there the monitor records nothing.');
          }),
          name: 'Monitor freezes',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({
                onChanged: () => {
                  // The rows below only read this value through their `disabled` predicate.
                  this.refreshDomState();
                },
                propertyName: 'shouldMonitorFreezes',
                valueComponent: toggle
              });
            });
          }
        }),
        this.settingEx({
          desc: 'A frame or task at least this long, in milliseconds, counts as a freeze. 50 or more.',
          disabled: isOff,
          name: 'Freeze threshold',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'freezeThresholdInMilliseconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Keep a sampling CPU profile running in 10-second segments, and charge each freeze to the plugin whose code ran, to Obsidian, or to garbage collection, with the heaviest call stack. Each segment with freezes goes to the logs at once. Costs a fraction of a percent of the CPU; the details show the measured cost ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
          }),
          disabled: () => isOff() || Platform.isMobile,
          name: 'Name the plugin behind freezes',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldProfileFreezes', valueComponent: toggle });
            });
          }
        }),
        this.settingEx({
          desc: 'Show a notice once one plugin, Obsidian or garbage collection has blocked the window for this many seconds of the last 60. Many short freezes count together. The notice hides by itself after 10 seconds. A culprit named while it is open is added to it and starts its time again, and the details keep what it said. Its report is saved in the logs folder, and Open report opens it. Nothing is ever disabled.',
          disabled: () => isOff() || Platform.isMobile,
          name: 'Notice after blocked seconds',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'freezeNoticeBlockedSeconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'The same culprit is not named again within this many minutes, in a new notice or in the open one.',
          disabled: () => isOff() || Platform.isMobile,
          name: 'Notice cooldown',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'freezeNoticeCooldownInMinutes', valueComponent: numberComponent });
            });
          }
        })
      ]
    });
  }

  private getLoadOrderGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'Load order',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Obsidian loads the enabled plugins one at a time, in the order of ');
            appendCodeBlock(f, 'community-plugins.json');
            f.appendText('. With this on, this plugin keeps itself first in that order, so DevTools opened on load, the long stack traces and the debug namespaces are in place before any other plugin starts, and names any plugin that still loaded before it.');
            f.createEl('br');
            f.appendText('Turning it off leaves the order as it is.');
            f.createEl('br');
            f.appendText('⚠️ The new order applies from the next start of the app.');
          }),
          name: 'Load first',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldLoadFirst', valueComponent: toggle });
            });
          }
        })
      ]
    });
  }

  private getLogsGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'Logs',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Write what the monitors find to the logs folder: every freeze and memory sample, a CPU profile and a readable report of the freezes, the stall captures, and the startup history ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            f.appendText('A crash can only be explained by a log written before it. With this off, the notices, their details and the histories still work until Obsidian closes, and what you ask for by a command, such as a CPU profile or a heap snapshot, is still written.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Keep logs',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({
                onChanged: async (shouldKeepLogs) => {
                  this.refreshDomState();
                  if (!shouldKeepLogs) {
                    await this.logsComponent.offerToDeleteLogs();
                  }
                },
                propertyName: 'shouldKeepLogs',
                valueComponent: toggle
              });
            });
          }
        }),
        this.settingEx({
          desc: 'Delete the logs older than this many days. Only files the plugin wrote by itself are deleted, never what you asked for by a command.',
          disabled: () => Platform.isMobile,
          name: 'Keep logs for days',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'logsMaxAgeInDays', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'When the logs take more than this, in megabytes, delete the oldest profiles, reports and stall captures. The trails count toward it, and are limited by the setting below. What you asked for by a command, and heap snapshots, do not count.',
          disabled: () => Platform.isMobile,
          name: 'Logs size limit',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'logsMaxSizeInMegabytes', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('When ');
            appendCodeBlock(f, 'freeze-trail.jsonl');
            f.appendText(', ');
            appendCodeBlock(f, 'memory-trail.jsonl');
            f.appendText(' or ');
            appendCodeBlock(f, 'startup-history.jsonl');
            f.appendText(' grows past this size, in megabytes, it is renamed to a single backup and started again.');
          }),
          disabled: () => Platform.isMobile || !this.pluginSettingsComponent.settings.shouldKeepLogs,
          name: 'Trail size limit',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'trailMaxSizeInMegabytes', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            const folder = this.logsComponent.getFolder();
            if (folder === null) {
              f.appendText('No logs are written on this device ');
              f.createEl('strong', { text: '(Desktop only)' });
              f.appendText('.');
              return;
            }
            appendCodeBlock(f, folder);
            f.createEl('br');
            f.appendText('It is under the system temp folder, so the logs stay out of the vault and its sync. Your system may clean that folder.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Logs folder',
          render: (setting) => {
            setting.addButton((button) => {
              button
                .setButtonText('Open logs folder')
                .onClick(() => {
                  invokeAsyncSafely(() => this.logsComponent.openFolder());
                });
            });
          }
        })
      ]
    });
  }

  private getMemoryTroubleshootingGroup(): SettingDefinitionGroup {
    const isOff = (): boolean => !this.pluginSettingsComponent.settings.shouldMonitorMemory || Platform.isMobile;
    return this.settingGroupEx({
      heading: 'Memory troubleshooting',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Sample the JavaScript heap on an interval and show it in the status bar ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            f.appendText('Warns when the heap nears its limit, which is when Obsidian\'s window goes blank from running out of memory.');
            f.createEl('br');
            f.appendText('Click the status bar readout for the history.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Desktop: Monitor memory',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({
                onChanged: () => {
                  // The rows below only read this value through their `disabled` predicate.
                  this.refreshDomState();
                },
                propertyName: 'shouldMonitorMemory',
                valueComponent: toggle
              });
            });
          }
        }),
        this.settingEx({
          desc: 'How often to sample the heap, in seconds.',
          disabled: isOff,
          name: 'Sample interval',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'memorySampleIntervalInSeconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'At this share of the heap limit, in percent, show a notice and log the heap spaces, the growth rate and the last command to the console. Long stack traces also pause at this share, with the monitor on or off, until the heap falls 5 points below it.',
          disabled: isOff,
          name: 'Warning threshold',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'memoryWarningThresholdInPercent', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'At this share of the heap limit, in percent, show a notice that Obsidian may crash, and write a heap snapshot if that is on.',
          disabled: isOff,
          name: 'Critical threshold',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'memoryCriticalThresholdInPercent', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Write a heap snapshot the first time in a session that the heap reaches the critical threshold, when Keep logs is on, the heap without its garbage is at most 1 GB, and the machine has the memory and the disk space for it.');
            f.createEl('br');
            f.appendText('⚠️ Obsidian stops responding while the snapshot is written, and writing it can take 20 times the memory of the heap.');
          }),
          disabled: isOff,
          name: 'Heap snapshot at the critical threshold',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldWriteHeapSnapshotOnCritical', valueComponent: toggle });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Keep Chromium\'s sampling heap profiler running, and write what it recorded as a ');
            appendCodeBlock(f, '.heapprofile');
            f.appendText(' at the warning and critical thresholds (at most every 5 minutes), in place of a heap snapshot that would not fit, and on the ');
            appendCodeBlock(f, 'Write allocation profile now');
            f.appendText(' command.');
            f.createEl('br');
            f.appendText('The trail names the plugins that allocated the most, garbage included, which is what a heap that swings up and down needs.');
          }),
          disabled: isOff,
          name: 'Sample allocations',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldSampleAllocations', valueComponent: toggle });
            });
          }
        })
      ]
    });
  }

  private getPluginDebugMessagesGroup(): SettingDefinitionGroup {
    const manifests = this.pluginDebugMessages.getPluginManifests();
    const pluginIds = this.getPluginIds();
    this.pluginDebugMessageToggles.clear();
    return this.settingGroupEx({
      heading: 'Plugin debug messages',
      items: [
        this.settingEx({
          desc: 'Every installed plugin with a checkbox, a filter, and all on / all off, in a pane that stays open while you change several of them.',
          name: 'Plugin debug messages view',
          render: (setting) => {
            setting.addButton((button) => {
              button
                .setButtonText('Open as a view')
                .onClick(() => {
                  invokeAsyncSafely(() => this.openPluginDebugMessagesView());
                });
            });
          }
        }),
        ...manifests.map((manifest) =>
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Show the debug messages of ');
              appendCodeBlock(f, manifest.name);
              f.appendText(': turns on the ');
              appendCodeBlock(f, manifest.id);
              f.appendText(' and ');
              appendCodeBlock(f, `${manifest.id}:*`);
              f.appendText(' debug namespaces.');
            }),
            name: manifest.name,
            render: (setting) => {
              this.refreshIfChanged(pluginIds, this.getPluginIds());
              setting.addToggle((toggle) => {
                toggle
                  .setValue(this.pluginDebugMessages.isEnabled(manifest.id))
                  .onChange((value) => {
                    if (this.isSyncingPluginDebugMessageToggles) {
                      return;
                    }

                    this.pluginDebugMessages.setEnabled(manifest.id, value);
                    this.debugNamespacesTextArea?.setValue(this.debugController.get().join('\n'));
                  });
                this.pluginDebugMessageToggles.set(manifest.id, toggle);
              });
            }
          })
        )
      ]
    });
  }

  private getPluginIds(): string {
    return this.pluginDebugMessages.getPluginManifests().map((manifest) => manifest.id).join('\n');
  }

  private getPluginLoadDelaysGroup(): SettingDefinitionGroup {
    const isOff = (): boolean => !this.pluginSettingsComponent.settings.shouldDelayPluginLoading;
    return this.settingGroupEx({
      heading: 'Plugin load delays',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Slow down the loading of the other plugins, to see how they behave on a slow or busy machine.');
            f.createEl('br');
            f.appendText(
              'Obsidian loads plugins one at a time, so this plugin keeps itself first in the load order while this is on, and names any plugin that still loaded before it.'
            );
            f.createEl('br');
            f.appendText('⚠️ The startup delays need a reload of the app.');
          }),
          name: 'Delay plugin loading',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({
                onChanged: () => {
                  // The rows below only read this value through their `disabled` predicate.
                  this.refreshDomState();
                },
                propertyName: 'shouldDelayPluginLoading',
                valueComponent: toggle
              });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('How each delay waits.');
            f.createEl('br');
            appendCodeBlock(f, 'Async');
            f.appendText(' - yields, like a slow plugin that awaits: timers and work that earlier plugins started keep running.');
            f.createEl('br');
            appendCodeBlock(f, 'Sync');
            f.appendText(' - blocks the app completely, like a CPU-heavy plugin.');
          }),
          disabled: isOff,
          name: 'Delay mode',
          render: (setting) => {
            setting.addDropdown((dropdown) => {
              dropdown.addOptions({
                [PluginLoadDelayMode.Async]: 'Async',
                [PluginLoadDelayMode.Sync]: 'Sync'
              });
              this.bind({ propertyName: 'pluginLoadDelayMode', valueComponent: dropdown });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('When each plugin\'s delay runs.');
            f.createEl('br');
            appendCodeBlock(f, 'Before onload');
            f.appendText(' - before the plugin starts loading, as if the plugins before it were slow.');
            f.createEl('br');
            appendCodeBlock(f, 'After onload');
            f.appendText(' - after the plugin has loaded, as if it were slow itself: what it started already runs.');
          }),
          disabled: isOff,
          name: 'Delay position',
          render: (setting) => {
            setting.addDropdown((dropdown) => {
              dropdown.addOptions({
                /* eslint-disable perfectionist/sort-objects -- Need to keep order. */
                [PluginLoadDelayPosition.BeforeOnload]: 'Before onload',
                [PluginLoadDelayPosition.AfterOnload]: 'After onload'
                /* eslint-enable perfectionist/sort-objects -- Need to keep order. */
              });
              this.bind({ propertyName: 'pluginLoadDelayPosition', valueComponent: dropdown });
            });
          }
        }),
        this.settingEx({
          desc: 'The delay, in milliseconds, for every plugin not listed below. 0 delays none of them.',
          disabled: isOff,
          name: 'Default delay',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'defaultPluginLoadDelayInMilliseconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Delays for single plugins, in milliseconds, one per line: ');
            appendCodeBlock(f, '<plugin-id>: <milliseconds>');
            f.appendText('.');
            f.createEl('br');
            f.appendText('Use 0 to leave a plugin out of the default delay.');
          }),
          disabled: isOff,
          name: 'Delays per plugin',
          render: (setting) => {
            setting.addTextArea((textArea) => {
              this.bind({
                componentToPluginSettingsValueConverter: parsePluginLoadDelays,
                pluginSettingsToComponentValueConverter: formatPluginLoadDelays,
                propertyName: 'pluginLoadDelaysInMilliseconds',
                valueComponent: textArea
              });
              textArea.inputEl.addClass('plugin-load-delays-setting-control');
            });
          }
        }),
        this.settingEx({
          desc: 'Up to this many milliseconds, picked at random, added to each plugin\'s delay, so the timing differs from one start to the next.',
          disabled: isOff,
          name: 'Random jitter',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'pluginLoadDelayJitterInMilliseconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'At startup, the delay, in milliseconds, before the metadata cache starts its first resolve, after every plugin has loaded.',
          disabled: isOff,
          name: 'Metadata cache delay',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'metadataCacheInitializeDelayInMilliseconds', valueComponent: numberComponent });
            });
          }
        }),
        this.settingEx({
          desc: 'At startup, the delay, in milliseconds, before the workspace layout loads, which is when the layout becomes ready.',
          disabled: isOff,
          name: 'Layout delay',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'layoutLoadDelayInMilliseconds', valueComponent: numberComponent });
            });
          }
        })
      ]
    });
  }

  private getPluginLoadTimesGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'Plugin load times',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('Time how long each other plugin takes to load. At startup, a notice names the slowest ones, and on desktop each startup is appended to ');
            appendCodeBlock(f, 'startup-history.jsonl');
            f.appendText(' in the logs folder, so startups can be compared.');
            f.createEl('br');
            f.appendText('The plugin load delays are not counted. This plugin keeps itself first in the load order while this is on.');
            f.createEl('br');
            f.appendText('⚠️ Measuring the startup needs a reload of the app.');
          }),
          name: 'Measure plugin load times',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({ propertyName: 'shouldMeasurePluginLoadTimes', valueComponent: toggle });
            });
          }
        })
      ]
    });
  }

  private getStallCaptureGroup(): SettingDefinitionGroup {
    return this.settingGroupEx({
      heading: 'Stall capture',
      items: [
        this.settingEx({
          desc: createFragment((f) => {
            f.appendText('When Obsidian stays frozen for the threshold below, pause it for an instant, record the JavaScript call stack that was running, with the plugin it belongs to, and let it go on. The stack goes to ');
            appendCodeBlock(f, 'stall-<time>.json');
            f.appendText(' and a line to ');
            appendCodeBlock(f, 'memory-trail.jsonl');
            f.appendText(' in the logs folder, again every threshold while the freeze lasts, so a stack that never changes shows as such. The freeze monitor cannot do this: it reports a freeze only once it ends ');
            f.createEl('strong', { text: '(Desktop only)' });
            f.appendText('.');
            f.createEl('br');
            f.appendText('A watchdog in the main process notices the freeze. It keeps the debugger attached to the window with its breakpoints off, so a ');
            appendCodeBlock(f, 'debugger');
            f.appendText(' statement does not stop Obsidian while it runs. It also keeps ');
            appendCodeBlock(f, 'health.json');
            f.appendText(' in the logs folder, which tells a script outside Obsidian whether the window is stuck. While Keep logs is off, the health file is kept but no stack is recorded.');
          }),
          disabled: () => Platform.isMobile,
          name: 'Capture stalls',
          render: (setting) => {
            setting.addToggle((toggle) => {
              this.bind({
                onChanged: () => {
                  this.refreshDomState();
                },
                propertyName: 'shouldCaptureStalls',
                valueComponent: toggle
              });
            });
          }
        }),
        this.settingEx({
          desc: 'Obsidian frozen for this many seconds counts as a stall. 5 or more.',
          disabled: () => Platform.isMobile || !this.pluginSettingsComponent.settings.shouldCaptureStalls,
          name: 'Stall threshold',
          render: (setting) => {
            setting.addNumber((numberComponent) => {
              this.bind({ propertyName: 'stallThresholdInSeconds', valueComponent: numberComponent });
            });
          }
        })
      ]
    });
  }

  private refreshIfChanged(renderedIds: string, currentIds: string): void {
    if (this.isRefreshScheduled || currentIds === renderedIds) {
      return;
    }

    // Obsidian renders the definitions it stored when the tab was added, so a debug switch registered or a plugin
    // installed since then has no row yet. Rebuilding them from inside a render would re-enter it, so the rebuild runs
    // right after.
    this.isRefreshScheduled = true;
    window.setTimeout(() => {
      this.isRefreshScheduled = false;
      this.refresh();
    }, 0);
  }

  private syncPluginDebugMessageToggles(): void {
    // A toggle's `setValue` fires its own change handler, which must not write the namespaces the user is typing back.
    this.isSyncingPluginDebugMessageToggles = true;
    try {
      for (const [pluginId, toggle] of this.pluginDebugMessageToggles) {
        toggle.setValue(this.pluginDebugMessages.isEnabled(pluginId));
      }
    } finally {
      this.isSyncingPluginDebugMessageToggles = false;
    }
  }
}

function getDebugSwitchIds(): string {
  return getDebugSwitches().map((debugSwitch) => debugSwitch.id).join('\n');
}
