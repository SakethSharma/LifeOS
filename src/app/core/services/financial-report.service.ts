import { Injectable, inject } from '@angular/core';
import { TransactionService } from './transaction.service';
import { CreditCardService } from './credit-card.service';
import { TripService } from './trip.service';
import { SettingsService } from './settings.service';
import { buildFinancialReport, type FinancialReport } from '../utilities/financial-report';
import { buildReportDocument, reportMoney, type ReportDocument, type ReportDocumentOptions } from '../utilities/report-document';
import { buildReportPdf } from '../utilities/report-pdf';
import { formatDateDisplay } from '../utilities/format.util';
import type { ReportThemeMode } from '../utilities/report-theme';
import type { ReportPeriod } from '../utilities/report-period';
import { saveGeneratedFile, type FileSaveOutcome } from '../utilities/file-save';
import { ReceiptFiles, receiptFilesAvailable } from './receipt-files.native';
import { downloadBlob } from '../../features/transactions/receipt-image';
import { renderReportPdf } from './report-pdf.renderer';

/**
 * The Personal Financial Health Report from the data on this device: the same transactions,
 * cards and trips every other screen uses. Deterministic calculations only;
 * no AI and no network.
 */
@Injectable({ providedIn: 'root' })
export class FinancialReportService {
  private readonly transactions = inject(TransactionService);
  private readonly cards = inject(CreditCardService);
  private readonly trips = inject(TripService);
  private readonly settings = inject(SettingsService);

  /** Makes sure trips and their balance entries are loaded (they load lazily elsewhere). */
  async ensureLoaded(): Promise<void> {
    if (!this.trips.loaded()) await this.trips.loadAll();
  }

  /** Works out every figure for the period (the expensive part; done once per Generate). */
  generate(period: ReportPeriod, now: Date = new Date()): FinancialReport {
    const symbol = this.settings.currencySymbol();
    return buildFinancialReport(
      {
        period,
        transactions: this.transactions.transactions(),
        cards: this.cards.cards(),
        trips: this.trips.trips(),
        tripLedger: this.trips.ledger(),
        currencySymbol: symbol,
        generatedAt: now,
      },
      { money: (v) => reportMoney(v, symbol), date: (d) => formatDateDisplay(d, true) },
    );
  }

  /**
   * The report's words, tables and charts in the app's current theme (cheap; redone when the
   * theme changes). Without options the charts are sized for the PDF.
   */
  document(report: FinancialReport, mode: ReportThemeMode, options?: ReportDocumentOptions): ReportDocument {
    return buildReportDocument(report, mode, options);
  }

  /** "LifeOS-Financial-Report-2026-10-01_to_2026-12-31.pdf" */
  fileName(period: ReportPeriod): string {
    return `LifeOS-Financial-Report-${period.from}_to_${period.to}.pdf`;
  }

  /** Builds the PDF on this device and saves it (Downloads on Android, the browser's downloads elsewhere). */
  async downloadPdf(document: ReportDocument, period: ReportPeriod): Promise<FileSaveOutcome> {
    const blob = await renderReportPdf(buildReportPdf(document));
    return saveGeneratedFile(
      blob,
      this.fileName(period),
      {
        nativeAvailable: receiptFilesAvailable(),
        nativeSave: (args) => ReceiptFiles.saveToDownloads({ ...args, mimeType: 'application/pdf' }),
        browserDownload: downloadBlob,
      },
      { label: 'Report', canShare: false },
    );
  }
}
