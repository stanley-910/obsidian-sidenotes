import { App, PluginSettingTab, Setting } from "obsidian";
import type SidenotesPlugin from "./main";
import type { SidenotesSettings } from "./types";

export class SidenotesSettingTab extends PluginSettingTab {
  plugin: SidenotesPlugin;

  constructor(app: App, plugin: SidenotesPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Display mode")
      .setDesc("Show annotations in the margin or in a side panel")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("margin", "Margin (inline)")
          .addOption("panel", "Side panel")
          .setValue(this.plugin.settings.displayMode)
          .onChange(async (value) => {
            this.plugin.settings.displayMode = value as SidenotesSettings["displayMode"];
            await this.plugin.saveSettings();
            this.plugin.refreshEditorExtensions();
          })
      );

    new Setting(containerEl)
      .setName("Margin position")
      .setDesc("Which side of the editor to show margin notes")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("right", "Right")
          .addOption("left", "Left")
          .setValue(this.plugin.settings.marginPosition)
          .onChange(async (value) => {
            this.plugin.settings.marginPosition = value as SidenotesSettings["marginPosition"];
            await this.plugin.saveSettings();
            this.plugin.refreshEditorExtensions();
          })
      );

    new Setting(containerEl)
      .setName("Show timestamps")
      .setDesc("Display time/date on annotation entries")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showTimestamps).onChange(async (value) => {
          this.plugin.settings.showTimestamps = value;
          await this.plugin.saveSettings();
          this.plugin.refreshEditorExtensions();
          this.plugin.refreshPanel();
        })
      );

    new Setting(containerEl)
      .setName("Compact mode")
      .setDesc("Show only first comment and reply count in margin")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.compactMode).onChange(async (value) => {
          this.plugin.settings.compactMode = value;
          await this.plugin.saveSettings();
          this.plugin.refreshEditorExtensions();
          this.plugin.refreshPanel();
        })
      );

    new Setting(containerEl)
      .setName("Font")
      .setDesc("Font family for sidenote cards")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("text", "Text font")
          .addOption("interface", "Interface font")
          .addOption("monospace", "Monospace font")
          .setValue(this.plugin.settings.fontFamily)
          .onChange(async (value) => {
            this.plugin.settings.fontFamily = value as SidenotesSettings["fontFamily"];
            await this.plugin.saveSettings();
            this.plugin.refreshEditorExtensions();
          })
      );

    new Setting(containerEl)
      .setName("Auto-hide resolved")
      .setDesc("Hide resolved annotations from the margin/panel")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoHideResolved).onChange(async (value) => {
          this.plugin.settings.autoHideResolved = value;
          await this.plugin.saveSettings();
          this.plugin.refreshEditorExtensions();
          this.plugin.refreshPanel();
        })
      );
  }
}
