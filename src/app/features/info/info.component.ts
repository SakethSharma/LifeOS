import { Component, ElementRef, Injector, WritableSignal, afterNextRender, computed, inject, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { AiService } from "../../core/services/ai.service";
import type { AiProviderId } from "../../core/ai/ai-contract";
import { AI_CONNECT_FRAGMENT, AI_KEY_GUIDE_FRAGMENT, AI_PROVIDERS, getProviderInfo, isCloudProvider, providerShortName } from "../../core/ai/ai-provider-guides";
import { INFO_AI_FRAGMENT, INFO_PRIVACY_FRAGMENT, scrollToSection } from "../../core/utilities/section-links";
import { CollapsibleSectionComponent } from "../../shared/components/collapsible-section/collapsible-section.component";
import { AiConnectionPanelComponent } from "./components/ai-connection-panel/ai-connection-panel.component";
import { AiSetupCarouselComponent } from "./components/ai-setup-carousel/ai-setup-carousel.component";

/**
 * App information, privacy, and everything about setting up AI. Each section
 * opens and closes on its own; links elsewhere in the app deep-link here with
 * #app-privacy / #ai-insights (that section, expanded), #ai-connect
 * (connection panel) or #ai-key-guide (API key carousel).
 */
@Component({
  selector: "app-info",
  standalone: true,
  imports: [CollapsibleSectionComponent, AiConnectionPanelComponent, AiSetupCarouselComponent],
  templateUrl: "./info.component.html",
  styleUrl: "./info.component.scss",
})
export class InfoComponent {
  private ai = inject(AiService);
  private route = inject(ActivatedRoute);
  private injector = inject(Injector);

  private privacySection = viewChild<ElementRef<HTMLElement>>("privacySection");
  private aiSection = viewChild<ElementRef<HTMLElement>>("aiSection");
  private connectSection = viewChild<ElementRef<HTMLElement>>("connectSection");
  private guideSection = viewChild<ElementRef<HTMLElement>>("guideSection");
  private connectionPanel = viewChild(AiConnectionPanelComponent);

  privacyOpen = signal(false);
  aiOpen = signal(false);
  howOpen = signal(false);
  connectOpen = signal(true);
  guideOpen = signal(false);
  aiPrivacyOpen = signal(false);
  troubleshootingOpen = signal(false);

  readonly providers = AI_PROVIDERS;

  guideProvider = signal<AiProviderId>(isCloudProvider(this.ai.activeProvider()) ? (this.ai.activeProvider() as AiProviderId) : "gemini");

  aiPill = computed(() => {
    const status = this.ai.status();

    const active = this.ai.activeProvider();
    const name = active ? providerShortName(active) : "";

    if (status.state === "testing") return { cls: "testing", text: "Connecting…" };
    if (status.state === "not_configured") return { cls: "off", text: "Not connected" };
    if (status.state === "error") return { cls: "issue", text: `${name}: connection issue` };
    if (status.state === "not_tested") return { cls: "issue", text: `${name}: not tested` };
    return { cls: "on", text: `${name} connected` };
  });

  constructor() {
    // Fragment changes also arrive while already on /info (e.g. a repeated link tap).
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      if (fragment === INFO_PRIVACY_FRAGMENT) {
        this.showSection(this.privacyOpen, () => this.privacySection());
      } else if (fragment === INFO_AI_FRAGMENT) {
        this.showSection(this.aiOpen, () => this.aiSection());
      } else if (fragment === AI_CONNECT_FRAGMENT) {
        this.showConnect();
      } else if (fragment === AI_KEY_GUIDE_FRAGMENT) {
        this.showKeyGuide();
      }
    });
  }

  /** Expands a top-level accordion and brings it into view. */
  private showSection(open: WritableSignal<boolean>, section: () => ElementRef<HTMLElement> | undefined): void {
    open.set(true);
    this.afterRender(() => scrollToSection(section()?.nativeElement));
  }

  /** Opens "Connect AI to LifeOS", scrolls to it and focuses the key field. */
  showConnect(): void {
    this.aiOpen.set(true);
    this.connectOpen.set(true);

    this.afterRender(() => {
      scrollToSection(this.connectSection()?.nativeElement);
      // Opens the key form where it's needed (a failing key, or nothing configured yet).
      this.connectionPanel()?.focusForSetup();
    });
  }

  /** "Don't have a key? See how" — opens the carousel even if it was collapsed, and brings it into view. */
  showKeyGuide(provider?: AiProviderId): void {
    if (provider) {
      this.guideProvider.set(provider);
    }

    this.aiOpen.set(true);
    this.guideOpen.set(true);

    this.afterRender(() => {
      const section = this.guideSection()?.nativeElement;
      scrollToSection(section);
      section?.querySelector<HTMLElement>(".carousel")?.focus({ preventScroll: true });
    });
  }

  selectGuideProvider(provider: AiProviderId): void {
    this.guideProvider.set(provider);
  }

  private afterRender(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }
}
