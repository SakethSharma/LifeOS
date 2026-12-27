import { Component, computed, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { AiService } from "../../core/services/ai.service";
import { SettingsService } from "../../core/services/settings.service";
import { TransactionService } from "../../core/services/transaction.service";
import { TripService } from "../../core/services/trip.service";
import { ExportImportService } from "../../core/services/export-import.service";
import { SUPPORTED_CURRENCIES } from "../../core/models/settings.model";
import { AI_CONNECT_FRAGMENT, providerLabel } from "../../core/ai/ai-provider-guides";
import { ConfirmDialogComponent } from "../../shared/components/confirm-dialog/confirm-dialog.component";
import { CreditCardsComponent } from "./credit-cards/credit-cards.component";
import { CreditCardService } from "../../core/services/credit-card.service";

@Component({
  selector: "app-settings",
  standalone: true,
  imports: [RouterLink, ConfirmDialogComponent, CreditCardsComponent],
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.scss",
})
export class SettingsComponent {
  private ai = inject(AiService);
  private settings = inject(SettingsService);
  private transactions = inject(TransactionService);
  private trips = inject(TripService);
  private data = inject(ExportImportService);
  private creditCards = inject(CreditCardService);

  readonly aiConnectFragment = AI_CONNECT_FRAGMENT;
  readonly currencies = SUPPORTED_CURRENCIES;

  currency = computed(() => this.settings.settings()?.currency ?? "INR");
  transactionCount = computed(() => this.transactions.transactions().length);
  tripCount = computed(() => this.trips.trips().length);
  cardCount = computed(() => this.creditCards.cards().length);

  busy = signal(false);
  status = signal<{ text: string; tone: "ok" | "error" } | null>(null);
  confirmingDelete = signal(false);

  aiConnection = this.ai.connection;

  aiProviderLabel = computed(() => {
    const c = this.aiConnection();
    if (!c) return "";

    const others = Object.keys(this.ai.connections()).length - 1;
    const label = providerLabel(c.provider) + (c.model ? ` · ${c.model}` : "");
    return others > 0 ? `${label} (+${others} more configured)` : label;
  });

  aiStatusText = computed(() => {
    if (!this.aiConnection()) return "AI not connected";

    switch (this.ai.status().state) {
      case "error":
        return "AI connection issue";
      case "not_tested":
        return "AI provider not tested";
      default:
        return "AI connected";
    }
  });

  async setCurrency(code: string): Promise<void> {
    await this.run(() => this.settings.setCurrency(code), "Currency updated");
  }

  exportBackup(): void {
    this.data.download(this.data.backupJson(), `lifeos_backup_${stamp()}.json`, "application/json");
    this.status.set({ text: `Backup downloaded (lifeos_backup_${stamp()}.json). Check your Downloads folder.`, tone: "ok" });
  }

  exportCsv(): void {
    this.data.download("\uFEFF" + this.data.csv(), `lifeos_transactions_${stamp()}.csv`, "text/csv;charset=utf-8");
    this.status.set({ text: `CSV downloaded (lifeos_transactions_${stamp()}.csv). Check your Downloads folder.`, tone: "ok" });
  }

  async onImportFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    await this.run(async () => {
      const r = await this.data.restore(file);
      return `Restored ${r.transactions} transaction(s)` + (r.trips ? `, ${r.trips} trip(s)` : "") + (r.creditCards ? `, ${r.creditCards} credit card(s)` : "") + ". Records with the same ID were replaced; nothing else was removed.";
    });
  }

  async deleteAll(): Promise<void> {
    this.confirmingDelete.set(false);
    await this.run(() => this.data.deleteAllData(), "All transactions, trips and credit cards were deleted.");
  }

  private async run(action: () => Promise<unknown>, success?: string): Promise<void> {
    this.busy.set(true);
    this.status.set(null);
    try {
      const result = await action();
      const text = success ?? (typeof result === "string" ? result : null);
      if (text) this.status.set({ text, tone: "ok" });
    } catch (err) {
      console.error(err);
      this.status.set({ text: err instanceof Error && err.message ? err.message : "Something went wrong. Please try again.", tone: "error" });
    } finally {
      this.busy.set(false);
    }
  }
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
