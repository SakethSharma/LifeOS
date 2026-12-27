import { Component, computed, inject, signal } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { CardInputError, CreditCardService } from "../../../core/services/credit-card.service";
import { SettingsService } from "../../../core/services/settings.service";
import { TransactionService } from "../../../core/services/transaction.service";
import { cardRemovalPlan, type CardInputErrors, type CreditCardAccount } from "../../../core/utilities/credit-card.util";
import { formatCurrency } from "../../../core/utilities/format.util";
import { ConfirmDialogComponent } from "../../../shared/components/confirm-dialog/confirm-dialog.component";
import { CurrencyFormatPipe } from "../../../shared/pipes/currency-format.pipe";

interface PendingConfirm {
  kind: "remove" | "link";
  title: string;
  message: string;
  confirmText: string;
  danger: boolean;
  run: () => Promise<string>;
}

/**
 * Settings → Credit Cards: register cards (name and limit), see what is owed
 * on each and how much credit is left, edit, archive or delete them, and link
 * card history saved before cards were registered.
 */
@Component({
  selector: "app-credit-cards",
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet, ConfirmDialogComponent, CurrencyFormatPipe],
  templateUrl: "./credit-cards.component.html",
  styleUrl: "./credit-cards.component.scss",
})
export class CreditCardsComponent {
  private service = inject(CreditCardService);
  private settings = inject(SettingsService);
  private transactions = inject(TransactionService);

  symbol = this.settings.currencySymbol;
  accounts = this.service.accounts;
  totals = this.service.totals;
  activeCards = this.service.activeCards;

  cards = computed(() => this.accounts().cards);
  unassigned = computed(() => this.accounts().unassigned);

  /** "new" while adding, a card id while editing that card, null otherwise. */
  editing = signal<string | null>(null);
  formName = signal("");
  formLimit = signal<number | null>(null);
  formErrors = signal<CardInputErrors>({});

  busy = signal(false);
  status = signal<{ text: string; tone: "ok" | "error" } | null>(null);
  confirm = signal<PendingConfirm | null>(null);
  /** Chosen card per unassigned group, keyed by group key. */
  linkTarget = signal<Partial<Record<string, string>>>({});

  startAdd(): void {
    this.editing.set("new");
    this.formName.set("");
    this.formLimit.set(null);
    this.formErrors.set({});
    this.status.set(null);
  }

  startEdit(account: CreditCardAccount): void {
    if (!account.card) return;
    this.editing.set(account.card.id);
    this.formName.set(account.card.name);
    this.formLimit.set(account.card.creditLimit);
    this.formErrors.set({});
    this.status.set(null);
  }

  cancelEdit(): void {
    this.editing.set(null);
    this.formErrors.set({});
  }

  async saveForm(): Promise<void> {
    const id = this.editing();
    if (!id || this.busy()) return;
    const input = { name: this.formName(), creditLimit: this.formLimit() === null || (this.formLimit() as unknown) === "" ? null : Number(this.formLimit()) };
    this.busy.set(true);
    this.formErrors.set({});
    try {
      const card = id === "new" ? await this.service.add(input) : await this.service.update(id, input);
      this.editing.set(null);
      this.status.set({ text: id === "new" ? `${card.name} added.` : `${card.name} updated.`, tone: "ok" });
    } catch (err) {
      if (err instanceof CardInputError) {
        this.formErrors.set(err.errors);
      } else {
        console.error("Saving the card failed", err);
        this.status.set({ text: "The card could not be saved. Please try again.", tone: "error" });
      }
    } finally {
      this.busy.set(false);
    }
  }

  askRemove(account: CreditCardAccount): void {
    const card = account.card;
    if (!card) return;
    const plan = cardRemovalPlan(card.id, this.transactions.transactions());
    this.confirm.set(
      plan.action === "delete"
        ? {
            kind: "remove",
            title: `Delete ${card.name}?`,
            message: "This card has no transactions, so it is deleted. You can add it again later.",
            confirmText: "Delete Card",
            danger: true,
            run: async () => {
              await this.service.remove(card.id);
              return `${card.name} deleted.`;
            },
          }
        : {
            kind: "remove",
            title: `${card.name} has transactions`,
            message:
              `${plan.transactionCount} transaction(s) belong to this card, so it can't be deleted without losing their card details. ` +
              "It will be archived instead: hidden when you add new transactions, while its history, outstanding and analytics stay. You can restore it any time.",
            confirmText: "Archive Card",
            danger: false,
            run: async () => {
              await this.service.remove(card.id);
              return `${card.name} archived. Its ${plan.transactionCount} transaction(s) are kept.`;
            },
          },
    );
  }

  async restore(account: CreditCardAccount): Promise<void> {
    if (!account.card) return;
    const card = account.card;
    await this.run(async () => {
      await this.service.setArchived(card.id, false);
      return `${card.name} restored.`;
    });
  }

  chooseLinkTarget(key: string, cardId: string): void {
    this.linkTarget.update((m) => ({ ...m, [key]: cardId }));
  }

  askLink(group: CreditCardAccount): void {
    const cardId = this.linkTarget()[group.key];
    const card = cardId ? this.service.byId().get(cardId) : undefined;
    if (!card) return;
    const count = group.purchaseCount + group.repaymentCount + group.refundCount;
    this.confirm.set({
      kind: "link",
      title: `Link to ${card.name}?`,
      message:
        `The ${count} card transaction(s) saved as "${group.name}" will belong to ${card.name}. ` +
        `Its outstanding becomes ${this.money(this.afterLink(group, card.id))}. Only their card changes; amounts, dates, notes and trips stay.`,
      confirmText: "Link",
      danger: false,
      run: async () => {
        const n = await this.service.linkUnassigned(group.key, card.id);
        return `${n} transaction(s) linked to ${card.name}.`;
      },
    });
  }

  async confirmed(): Promise<void> {
    const pending = this.confirm();
    this.confirm.set(null);
    if (pending) await this.run(pending.run);
  }

  meterWidth(account: CreditCardAccount): number {
    return Math.min(100, account.utilizationPct ?? 0);
  }

  money(amount: number): string {
    return formatCurrency(amount, this.symbol());
  }

  private afterLink(group: CreditCardAccount, cardId: string): number {
    const target = this.cards().find((a) => a.key === cardId);
    return Math.max(0, (target?.net ?? 0) + group.net);
  }

  private async run(action: () => Promise<string>): Promise<void> {
    this.busy.set(true);
    this.status.set(null);
    try {
      this.status.set({ text: await action(), tone: "ok" });
    } catch (err) {
      console.error(err);
      this.status.set({ text: err instanceof Error && err.message ? err.message : "Something went wrong. Please try again.", tone: "error" });
    } finally {
      this.busy.set(false);
    }
  }
}
