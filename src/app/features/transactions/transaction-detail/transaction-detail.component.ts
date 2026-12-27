import { Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TransactionService } from '../../../core/services/transaction.service';
import { TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import { CreditCardService } from '../../../core/services/credit-card.service';
import { cardLabel } from '../../../core/utilities/credit-card.util';
import type { Transaction } from '../../../core/models/transaction.model';
import { buildReceiptModel, receiptFileName } from '../../../core/utilities/receipt.util';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { TransactionFormDialogComponent } from '../../../shared/components/transaction-form-dialog/transaction-form-dialog.component';
import { downloadBlob, renderReceiptPng } from '../receipt-image';
import { blobToBase64, saveGeneratedFile } from '../../../core/utilities/file-save';
import { ReceiptFiles, receiptFilesAvailable } from '../../../core/services/receipt-files.native';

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
  private creditCards = inject(CreditCardService);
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
    return tx ? buildReceiptModel(tx, this.trip(), this.settings.currencySymbol(), cardLabel(tx, this.creditCards.byId())) : null;
  });

  editing = signal(false);
  confirmingDelete = signal(false);
  /** Which receipt action is running, if any. */
  busy = signal<'download' | 'share' | null>(null);
  shareMessage = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  /** The last generated image, reused until the transaction changes. */
  private lastImage: { blob: Blob; name: string } | null = null;
  /** Share is offered by the Android app (native share sheet) or a browser that can share files. */
  readonly canShare = receiptFilesAvailable() || supportsFileShare(probeFile());

  private async receiptImage(): Promise<{ blob: Blob; name: string } | null> {
    const tx = this.transaction();
    const model = this.receipt();
    if (!tx || !model) return null;
    if (!this.lastImage) {
      this.lastImage = { blob: await renderReceiptPng(model, new Date()), name: receiptFileName(tx) };
    }
    return this.lastImage;
  }

  /** Saves the receipt PNG: Downloads on Android, the browser's downloads elsewhere. */
  async downloadReceipt(): Promise<void> {
    if (this.busy()) return;
    this.busy.set('download');
    this.shareMessage.set(null);
    try {
      const image = await this.receiptImage();
      if (!image) return;
      const outcome = await saveGeneratedFile(image.blob, image.name, {
        nativeAvailable: receiptFilesAvailable(),
        nativeSave: (args) => ReceiptFiles.saveToDownloads(args),
        browserDownload: downloadBlob,
      });
      if (!outcome.ok) console.error('Receipt save failed', outcome.message);
      this.shareMessage.set({ kind: outcome.ok ? 'ok' : 'error', text: outcome.message });
    } catch (err) {
      console.error('Receipt image failed', err);
      this.shareMessage.set({ kind: 'error', text: 'The receipt image could not be created on this device.' });
    } finally {
      this.busy.set(null);
    }
  }

  /** System share sheet with the receipt PNG attached. */
  async shareReceipt(): Promise<void> {
    if (this.busy()) return;
    this.busy.set('share');
    this.shareMessage.set(null);
    try {
      const image = await this.receiptImage();
      if (!image) return;
      if (receiptFilesAvailable()) {
        await ReceiptFiles.share({ fileName: image.name, mimeType: 'image/png', base64: await blobToBase64(image.blob), title: 'Share receipt' });
        return;
      }
      const file = new File([image.blob], image.name, { type: 'image/png' });
      await navigator.share({ files: [file], title: 'LifeOS receipt' });
    } catch (err) {
      // Closing the share sheet is not an error.
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error('Sharing failed', err);
        this.shareMessage.set({ kind: 'error', text: 'Sharing is not available right now. Use Download instead.' });
      }
    } finally {
      this.busy.set(null);
    }
  }

  onSaved(): void {
    this.editing.set(false);
    this.lastImage = null;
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

function probeFile(): File | null {
  try {
    return new File([new Uint8Array([0])], 'probe.png', { type: 'image/png' });
  } catch {
    return null;
  }
}

function supportsFileShare(file: File | null): boolean {
  if (!file) return false;
  try {
    return typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}
