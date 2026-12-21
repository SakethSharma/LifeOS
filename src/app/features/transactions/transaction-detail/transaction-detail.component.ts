import { Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TransactionService } from '../../../core/services/transaction.service';
import { TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import type { Transaction } from '../../../core/models/transaction.model';
import { buildReceiptModel, receiptFileName } from '../../../core/utilities/receipt.util';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { TransactionFormDialogComponent } from '../../../shared/components/transaction-form-dialog/transaction-form-dialog.component';
import { downloadBlob, renderReceiptPng } from '../receipt-image';

/** Receipt-style view of one transaction (route: /transactions/:id). */
@Component({
  selector: 'app-transaction-detail',
  imports: [RouterLink, ConfirmDialogComponent, EmptyStateComponent, TransactionFormDialogComponent],
  templateUrl: './transaction-detail.component.html',
  styleUrl: './transaction-detail.component.scss',
})
export class TransactionDetailComponent {
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private settings = inject(SettingsService);
  private router = inject(Router);

  /** Route parameter (component input binding). */
  id = input.required<string>();

  transaction = computed<Transaction | null>(() => this.transactionService.byId().get(this.id()) ?? null);
  trip = computed(() => {
    const tripId = this.transaction()?.tripId;
    return tripId ? (this.tripService.get(tripId) ?? null) : null;
  });
  receipt = computed(() => {
    const tx = this.transaction();
    return tx ? buildReceiptModel(tx, this.trip(), this.settings.currencySymbol()) : null;
  });

  editing = signal(false);
  confirmingDelete = signal(false);
  sharing = signal(false);
  shareMessage = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  /** The last generated image, kept so "Share" can reuse it. */
  private lastImage: { blob: Blob; name: string } | null = null;
  canNativeShare = signal(false);

  async shareReceipt(): Promise<void> {
    const tx = this.transaction();
    const model = this.receipt();
    if (!tx || !model || this.sharing()) return;

    this.sharing.set(true);
    this.shareMessage.set(null);

    try {
      const blob = await renderReceiptPng(model, new Date());
      const name = receiptFileName(tx);
      this.lastImage = { blob, name };
      downloadBlob(blob, name);
      this.shareMessage.set({ kind: 'ok', text: `Receipt downloaded as ${name}. Find it in your Downloads folder.` });
      this.canNativeShare.set(supportsFileShare(new File([blob], name, { type: 'image/png' })));
    } catch (err) {
      console.error('Receipt image failed', err);
      this.shareMessage.set({ kind: 'error', text: 'The receipt image could not be created on this device.' });
    } finally {
      this.sharing.set(false);
    }
  }

  /** Native share sheet (where the browser supports sharing files). */
  async shareNative(): Promise<void> {
    if (!this.lastImage) return;
    const file = new File([this.lastImage.blob], this.lastImage.name, { type: 'image/png' });
    try {
      await navigator.share({ files: [file], title: 'LifeOS receipt' });
    } catch (err) {
      // Closing the share sheet is not an error.
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error('Sharing failed', err);
        this.shareMessage.set({ kind: 'error', text: 'Sharing is not available right now. The downloaded file is unaffected.' });
      }
    }
  }

  onSaved(): void {
    this.editing.set(false);
    this.lastImage = null;
    this.canNativeShare.set(false);
    this.shareMessage.set({ kind: 'ok', text: 'Transaction updated.' });
  }

  async delete(): Promise<void> {
    const tx = this.transaction();
    this.confirmingDelete.set(false);
    if (!tx) return;
    try {
      await this.transactionService.delete(tx.id);
      void this.router.navigate(['/transactions']);
    } catch (err) {
      console.error('Deleting the transaction failed', err);
      this.shareMessage.set({ kind: 'error', text: 'The transaction could not be deleted. Please try again.' });
    }
  }

  back(): void {
    if (history.length > 1) {
      history.back();
    } else {
      void this.router.navigate(['/transactions']);
    }
  }
}

function supportsFileShare(file: File): boolean {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}
