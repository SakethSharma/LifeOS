import { Component, computed, inject, signal } from '@angular/core';
import { AiService } from '../../../../core/services/ai.service';
import type { Diagnosis } from '../../../../core/ai/ai-diagnostics';
import { aiReadiness } from '../../../../core/ai/ai-readiness';
import { providerLabel } from '../../../../core/ai/ai-provider-guides';

/**
 * Android app only: the LifeOS AI service address and the owner access code,
 * plus "Check connection". The address is public and shown; the access code
 * is typed once, saved only on this phone, never shown again (only "saved" /
 * "not set").
 */
@Component({
  selector: 'app-ai-backend-access',
  standalone: true,
  templateUrl: './ai-backend-access.component.html',
  styleUrl: './ai-backend-access.component.scss',
})
export class AiBackendAccessComponent {
  private ai = inject(AiService);

  readonly saved = this.ai.hasBackendAccessCode;
  readonly backend = this.ai.backend;
  readonly requestLog = this.ai.requestLog;

  /** The address requests go to, for display. */
  readonly backendHost = computed(() => {
    const url = this.backend().baseUrl;
    if (!url) return null;
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  });

  checking = signal(false);
  diagnosis = signal<Diagnosis | null>(null);
  checkError = signal<string | null>(null);

  /** The setup checklist at the top of the panel. */
  readonly readiness = computed(() => {
    const active = this.ai.activeProvider();
    return aiReadiness({
      addressHost: this.backendHost(),
      addressFromBuild: this.backend().source === 'build',
      accessCodeSaved: this.saved(),
      providerConnected: this.ai.isConnected(),
      providerLabel: active ? providerLabel(active) : null,
      lastCheck: this.diagnosis(),
    });
  });

  editingUrl = signal(false);
  urlInput = signal('');
  urlMessage = signal<string | null>(null);

  startUrlEdit(): void {
    this.urlInput.set(this.backend().source === 'device' ? (this.backend().baseUrl ?? '') : '');
    this.urlMessage.set(null);
    this.editingUrl.set(true);
  }

  onUrlInput(event: Event): void {
    this.urlInput.set((event.target as HTMLInputElement).value);
    this.urlMessage.set(null);
  }

  saveUrl(): void {
    const saved = this.ai.saveBackendUrl(this.urlInput());
    if (!saved) {
      this.urlMessage.set('Enter an https:// address with no path, for example your-api-site.netlify.app.');
      return;
    }
    this.editingUrl.set(false);
    this.diagnosis.set(null);
    // With both pieces in place, check straight away instead of waiting for the first AI request.
    if (this.saved()) void this.check();
  }

  cancelUrl(): void {
    this.editingUrl.set(false);
    this.urlMessage.set(null);
  }

  resetUrl(): void {
    this.ai.clearBackendUrl();
    this.diagnosis.set(null);
  }

  async check(): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    this.checkError.set(null);
    try {
      this.diagnosis.set(await this.ai.diagnose());
    } catch (err) {
      this.diagnosis.set(null);
      this.checkError.set("The check itself couldn't run. Please try again.");
      console.warn('[lifeos-ai] diagnosis failed', err instanceof Error ? err.name : 'unknown');
    } finally {
      this.checking.set(false);
    }
  }

  stepIcon(state: string): string {
    return state === 'ok' ? '✓' : state === 'fail' ? '✕' : state === 'warn' ? '!' : '–';
  }

  time(at: number): string {
    return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  editing = signal(false);
  codeInput = signal('');
  showCode = signal(false);
  validationMessage = signal<string | null>(null);
  justSaved = signal(false);

  onInput(event: Event): void {
    this.codeInput.set((event.target as HTMLInputElement).value);
    this.validationMessage.set(null);
  }

  startEdit(): void {
    this.editing.set(true);
    this.justSaved.set(false);
  }

  save(): void {
    if (!this.ai.saveBackendAccessCode(this.codeInput())) {
      this.validationMessage.set('That doesn’t look like a LifeOS access code. Paste the whole code (at least 32 letters, digits, - or _).');
      return;
    }

    this.reset();
    this.justSaved.set(true);
    this.diagnosis.set(null);
    if (this.backendHost()) void this.check();
  }

  cancel(): void {
    this.reset();
  }

  remove(): void {
    this.ai.clearBackendAccessCode();
    this.justSaved.set(false);
  }

  private reset(): void {
    this.codeInput.set('');
    this.showCode.set(false);
    this.validationMessage.set(null);
    this.editing.set(false);
  }
}
