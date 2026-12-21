import { Component, signal, computed, effect, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { DomSanitizer, SafeHtml } from "@angular/platform-browser";
import {
  NavigationEnd,
  Router,
  RouterOutlet,
  RouterLink,
  RouterLinkActive,
} from "@angular/router";
import { filter, map } from "rxjs";

import { SettingsService } from "../core/services/settings.service";
import { ThemeService } from "../core/services/theme.service";
import { BackButtonService } from "../core/services/back-button.service";
import { AppFooterComponent } from "../shared/components/app-footer/app-footer.component";

interface NavItem {
  label: string;
  icon: string;
  route: string;
}

@Component({
  selector: "app-layout",
  templateUrl: "./layout.component.html",
  styleUrl: "./layout.component.scss",
  imports: [RouterOutlet, RouterLink, RouterLinkActive, AppFooterComponent],
  host: {
    "(document:focusin)": "onFocusIn($event)",
    "(document:focusout)": "onFocusOut($event)",
  },
})
export class LayoutComponent {
  private readonly router = inject(Router);
  private readonly settings = inject(SettingsService);
  private readonly themeService = inject(ThemeService);
  private readonly backButton = inject(BackButtonService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly iconCache = new Map<string, SafeHtml>();

  sidebarOpen = signal(false);

  constructor() {
    // While the drawer is open, Android Back closes it before anything else.
    effect((onCleanup) => {
      if (this.sidebarOpen()) {
        onCleanup(this.backButton.register(() => this.closeSidebar()));
      }
    });
  }

  isDark = this.themeService.isDark;

  navItems: NavItem[] = [
    {
      label: "Dashboard",
      icon: "dashboard",
      route: "/dashboard",
    },
    {
      label: "Transactions",
      icon: "transactions",
      route: "/transactions",
    },
    {
      label: "Trips",
      icon: "trips",
      route: "/trips",
    },
    {
      label: "AI Insights",
      icon: "ai",
      route: "/ai-insights",
    },
    {
      label: "Info",
      icon: "info",
      route: "/info",
    },
    {
      label: "Settings",
      icon: "settings",
      route: "/settings",
    },
  ];

  bottomNavItems: NavItem[] = [
    {
      label: "Home",
      icon: "home",
      route: "/home",
    },
    {
      label: "Dashboard",
      icon: "dashboard",
      route: "/dashboard",
    },
    {
      label: "Transactions",
      icon: "transactions",
      route: "/transactions",
    },
    {
      label: "Trips",
      icon: "trips",
      route: "/trips",
    },
    {
      label: "AI",
      icon: "ai",
      route: "/ai-insights",
    },
  ];

  /**
   * True while a text field has focus on a phone-sized screen, i.e. the
   * on-screen keyboard is (almost certainly) open. The bottom bar is hidden
   * then so it doesn't sit on top of the keyboard and cover the field.
   */
  keyboardOpen = signal(false);

  // router.url is not reactive, so track navigations to keep the title current.
  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  pageTitle = computed(() => {
    const url = this.currentUrl();

    const item = this.navItems.find((navItem) => url.startsWith(navItem.route));

    return item?.label ?? "LifeOS";
  });

  onFocusIn(event: FocusEvent): void {
    this.keyboardOpen.set(isTextField(event.target) && isPhoneWidth());
  }

  onFocusOut(event: FocusEvent): void {
    // Moving focus straight to another text field keeps the keyboard open.
    if (!isTextField(event.relatedTarget)) {
      this.keyboardOpen.set(false);
    }
  }

  toggleSidebar(): void {
    this.sidebarOpen.update((isOpen) => !isOpen);
  }

  closeSidebar(): void {
    this.sidebarOpen.set(false);
  }

  async toggleTheme(): Promise<void> {
    const currentTheme = this.settings.theme();

    const isCurrentlyDark =
      currentTheme === "dark" ||
      (currentTheme === "system" && this.themeService.isDark());

    await this.settings.setTheme(isCurrentlyDark ? "light" : "dark");
  }

  // The SVG strings below are static constants. Angular's sanitizer strips <svg>
  // from [innerHTML], which left the nav icons blank, so they are marked trusted
  // (and cached so the binding value stays stable between change detections).
  getIcon(name: string): SafeHtml {
    let icon = this.iconCache.get(name);

    if (!icon) {
      icon = this.sanitizer.bypassSecurityTrustHtml(this.iconSvg(name));
      this.iconCache.set(name, icon);
    }

    return icon;
  }

  private iconSvg(name: string): string {
    const icons: Record<string, string> = {
      home: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',

      dashboard:
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',

      transactions:
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',

      trips:
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="3" y1="13" x2="21" y2="13"/></svg>',

      info: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
      ai: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v1.5a3 3 0 0 0 3 3 3 3 0 0 0 3-3V5a3 3 0 0 0-3-3z"/><path d="M12 14.5a3 3 0 0 0-3 3V19a3 3 0 0 0 6 0v-1.5a3 3 0 0 0-3-3z"/><path d="M5 8a3 3 0 0 0 0 6h1.5a3 3 0 0 0 0-6H5z"/><path d="M17.5 8a3 3 0 0 0 0 6H19a3 3 0 0 0 0-6h-1.5z"/></svg>',

      settings:
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    };

    return icons[name] ?? "";
  }
}

const NON_TEXT_INPUT_TYPES = ["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"];

function isTextField(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.includes(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

function isPhoneWidth(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches;
}
