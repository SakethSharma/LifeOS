import { Injectable, computed, inject, signal } from '@angular/core';
import type { CreditCard, CreditCardInput } from '../models/credit-card.model';
import { CreditCardRepository } from '../repositories/credit-card.repository';
import { generateId } from '../repositories/transaction.repository';
import { TransactionService } from './transaction.service';
import {
  cardAccountKey,
  cardRemovalPlan,
  creditCardAccounts,
  creditTotals,
  isCardEntry,
  normalizeCardName,
  totalOutstanding,
  validateCardInput,
  type CardInputErrors,
} from '../utilities/credit-card.util';
import { roundMoney } from '../utilities/money.util';

export class CardInputError extends Error {
  constructor(readonly errors: CardInputErrors) {
    super(errors.name ?? errors.creditLimit ?? 'Check the card details.');
  }
}

/**
 * Registered credit cards and their balances. Balances are never stored:
 * they are computed from the card transactions (credit-card.util.ts), so
 * adding, editing or deleting a transaction, or changing a limit, updates
 * every figure at once.
 */
@Injectable({ providedIn: 'root' })
export class CreditCardService {
  private repo = new CreditCardRepository();
  private transactionService = inject(TransactionService);

  private _cards = signal<CreditCard[]>([]);
  private _error = signal<string | null>(null);

  readonly cards = this._cards.asReadonly();
  readonly error = this._error.asReadonly();
  /** Cards new transactions can use (archived cards keep their history but take no new entries). */
  readonly activeCards = computed(() => this._cards().filter((c) => !c.archived).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  readonly byId = computed<ReadonlyMap<string, CreditCard>>(() => new Map(this._cards().map((c) => [c.id, c])));

  readonly accounts = computed(() => creditCardAccounts(this._cards(), this.transactionService.transactions()));
  readonly totalOutstanding = computed(() => totalOutstanding(this.accounts()));
  readonly totals = computed(() => creditTotals(this.accounts()));
  readonly hasCardActivity = computed(() => this.accounts().cards.length > 0 || this.accounts().unassigned.length > 0);

  async loadAll(): Promise<void> {
    this._error.set(null);
    try {
      this._cards.set(await this.repo.getAll());
    } catch (e) {
      console.error('Loading credit cards failed', e);
      this._error.set('Credit cards could not be loaded.');
    }
  }

  async add(input: CreditCardInput): Promise<CreditCard> {
    const errors = validateCardInput(input, this._cards());
    if (Object.keys(errors).length) throw new CardInputError(errors);
    const now = new Date().toISOString();
    const card: CreditCard = {
      id: generateId(),
      name: normalizeCardName(input.name),
      creditLimit: roundMoney(Number(input.creditLimit)),
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.add(card);
    this._cards.update((list) => [...list, card]);
    return card;
  }

  /** Changes a card's name and/or limit. Its figures update at once; a rename also updates the name on its transactions. */
  async update(id: string, input: CreditCardInput): Promise<CreditCard> {
    const existing = this.require(id);
    const errors = validateCardInput(input, this._cards(), id);
    if (Object.keys(errors).length) throw new CardInputError(errors);
    const card: CreditCard = {
      ...existing,
      name: normalizeCardName(input.name),
      creditLimit: roundMoney(Number(input.creditLimit)),
      updatedAt: new Date().toISOString(),
    };
    const changed = await this.repo.save(card, card.name !== existing.name);
    this.replace(card);
    this.transactionService.applyUpdates(changed);
    return card;
  }

  /**
   * Deletes a card without transactions. A card with transaction history is
   * archived instead (hidden from new transactions; history and figures kept).
   */
  async remove(id: string): Promise<'deleted' | 'archived'> {
    this.require(id);
    const plan = cardRemovalPlan(id, this.transactionService.transactions());
    if (plan.action === 'archive') {
      await this.setArchived(id, true);
      return 'archived';
    }
    await this.repo.deleteUnused(id);
    this._cards.update((list) => list.filter((c) => c.id !== id));
    return 'deleted';
  }

  async setArchived(id: string, archived: boolean): Promise<CreditCard> {
    const existing = this.require(id);
    const card: CreditCard = { ...existing, updatedAt: new Date().toISOString() };
    if (archived) card.archived = true;
    else delete card.archived;
    await this.repo.save(card, false);
    this.replace(card);
    return card;
  }

  /**
   * Links one group of unassigned card history (saved before cards were
   * registered) to a registered card, at the user's request.
   */
  async linkUnassigned(key: string, cardId: string): Promise<number> {
    const card = this.require(cardId);
    const group = this.accounts().unassigned.find((a) => a.key === key);
    if (!group) throw new Error('That card history is no longer unassigned.');
    const registered = new Set(this._cards().map((c) => c.id));
    const ids = this.transactionService
      .transactions()
      .filter((t) => isCardEntry(t) && cardAccountKey(t, registered) === key)
      .map((t) => t.id);
    const updated = await this.repo.link(ids, card);
    this.transactionService.applyUpdates(updated);
    return updated.length;
  }

  /** Restores cards from a backup (insert or replace by id). */
  async bulkPut(cards: CreditCard[]): Promise<void> {
    if (!cards.length) return;
    await this.repo.bulkPut(cards);
    await this.loadAll();
  }

  async deleteAll(): Promise<void> {
    await this.repo.deleteAll();
    this._cards.set([]);
  }

  private require(id: string): CreditCard {
    const card = this._cards().find((c) => c.id === id);
    if (!card) throw new Error('Card not found.');
    return card;
  }

  private replace(card: CreditCard): void {
    this._cards.update((list) => list.map((c) => (c.id === card.id ? card : c)));
  }
}
