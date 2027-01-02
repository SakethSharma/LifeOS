import { Component, DestroyRef, ElementRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { PageHeaderComponent } from '../../shared/components/page-header/page-header.component';
import { SelectComponent, type SelectOption } from '../../shared/components/select/select.component';
import { DateFieldComponent } from '../../shared/components/date-field/date-field.component';
import { SnackbarComponent } from '../../shared/components/snackbar/snackbar.component';
import { FinancialReportService } from '../../core/services/financial-report.service';
import { TransactionService } from '../../core/services/transaction.service';
import { ThemeService } from '../../core/services/theme.service';
import type { Direction, FinancialReport } from '../../core/utilities/financial-report';
import {
  REPORT_PERIOD_KINDS,
  defaultReportSelection,
  monthName,
  reportYearOptions,
  resolveReportPeriod,
  type ReportPeriodKind,
  type ReportPeriodSelection,
} from '../../core/utilities/report-period';
import { COMPACT_CHART_WIDTH, ledgerLines, type Cell, type LedgerDetail, type LedgerViewRow, type ReportDocument, type RichCell, type TableColumn } from '../../core/utilities/report-document';
import { reportCssVars, reportPalette, type ReportThemeMode } from '../../core/utilities/report-theme';

/** Shown when Download PDF is tapped before the current selection has been generated. */
export const GENERATE_FIRST_MESSAGE = 'Generate the Report first to download!';

/** Statement rows shown per page on screen (the PDF always contains every row). */
export const PREVIEW_LEDGER_PAGE = 50;

/** Shortest time the "Preparing your financial report" state stays up, so it reads as progress instead of a flicker. */
export const MIN_PREPARE_MS = 350;

type Busy = 'generate' | 'pdf' | null;

/** Screens this narrow get the compact (phone) chart layout. */
const COMPACT_QUERY = '(max-width: 560px)';

/**
 * Lets the browser paint the spinner before synchronous work starts. Animation frames are
 * paused while the page is hidden (another tab, or the app in the background), so a timer
 * caps the wait and generation never stalls.
 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const fallback = setTimeout(resolve, 100);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(() => { clearTimeout(fallback); resolve(); }, 0));
    }
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Component({
  selector: 'app-reports',
  imports: [PageHeaderComponent, SelectComponent, DateFieldComponent, SnackbarComponent],
  templateUrl: './reports.component.html',
  styleUrl: './reports.component.scss',
})
export class ReportsComponent implements OnInit {
  private readonly reports = inject(FinancialReportService);
  private readonly transactions = inject(TransactionService);
  private readonly theme = inject(ThemeService);

  readonly kinds = REPORT_PERIOD_KINDS;
  readonly selection = signal<ReportPeriodSelection>(defaultReportSelection());
  /** The calculated figures (worked out once per Generate). */
  readonly report = signal<FinancialReport | null>(null);
  /** The selection the current report was generated for (to tell when it is out of date). */
  private readonly generatedFor = signal<string | null>(null);
  readonly busy = signal<Busy>(null);
  readonly error = signal<string | null>(null);
  readonly message = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  readonly ledgerPage = signal(0);

  private readonly reportEl = viewChild<ElementRef<HTMLElement>>('reportEl');

  /** The app's theme (ThemeService is the source of truth); the report and its PDF follow it. */
  readonly mode = computed<ReportThemeMode>(() => (this.theme.isDark() ? 'dark' : 'light'));
  /** Phone-width screen: charts are drawn narrower so their labels stay readable. */
  readonly compact = signal(false);
  readonly cssVars = computed(() => reportCssVars(reportPalette(this.mode())));
  /** Words, tables and charts for the current theme: rebuilt when the theme changes, without recalculating figures. */
  readonly document = computed<ReportDocument | null>(() => {
    const r = this.report();
    return r ? this.reports.document(r, this.mode(), this.compact() ? { chartWidth: COMPACT_CHART_WIDTH } : {}) : null;
  });

  readonly resolved = computed(() => resolveReportPeriod(this.selection()));
  readonly period = computed(() => {
    const r = this.resolved();
    return r.ok ? r.period : null;
  });
  readonly resolveError = computed(() => {
    const r = this.resolved();
    return r.ok ? null : r.error;
  });

  readonly yearOptions = computed<SelectOption[]>(() => {
    const dates = this.transactions.transactions().map((t) => t.date).filter((d) => /^\d{4}-/.test(d));
    const oldest = dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null;
    return reportYearOptions(oldest).map((y) => ({ value: String(y), label: String(y) }));
  });
  readonly monthOptions: SelectOption[] = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: monthName(i + 1) }));
  readonly quarterOptions: SelectOption[] = [
    { value: '1', label: 'Q1 (Jan–Mar)' },
    { value: '2', label: 'Q2 (Apr–Jun)' },
    { value: '3', label: 'Q3 (Jul–Sep)' },
    { value: '4', label: 'Q4 (Oct–Dec)' },
  ];
  readonly halfOptions: SelectOption[] = [
    { value: '1', label: 'H1 (Jan–Jun)' },
    { value: '2', label: 'H2 (Jul–Dec)' },
  ];

  /** True when the shown report no longer matches the selected period or the data changed. */
  readonly stale = computed(() => !!this.report() && this.generatedFor() !== this.selectionKey());

  /**
   * Set by a successful Generate, cleared by any change to the selection: the
   * PDF is only offered for a report generated for exactly what is selected.
   */
  private readonly generatedForSelection = signal(false);
  readonly canDownload = computed(() => this.generatedForSelection() && !!this.report() && !this.stale());

  /** At most one snackbar; a new id restarts its timer. */
  readonly snackbar = signal<{ id: number; text: string } | null>(null);
  private snackbarId = 0;

  readonly ledgerRows = computed<LedgerViewRow[]>(() => {
    const block = this.document()?.sections.flatMap((s) => s.blocks).find((b) => b.type === 'ledger');
    return block && block.type === 'ledger' ? block.rows : [];
  });
  /** Zebra shading per record (continuation rows share their record's shade). */
  private readonly ledgerShade = computed(() => {
    let shade = false;
    return this.ledgerRows().map((r) => {
      if (!r.continuation) shade = !shade;
      return !shade;
    });
  });
  readonly ledgerPages = computed(() => Math.max(1, Math.ceil(this.ledgerRows().length / PREVIEW_LEDGER_PAGE)));
  readonly ledgerSlice = computed(() => {
    const start = this.ledgerPage() * PREVIEW_LEDGER_PAGE;
    const shade = this.ledgerShade();
    return this.ledgerRows().slice(start, start + PREVIEW_LEDGER_PAGE).map((row, i) => ({ row, alt: shade[start + i] }));
  });
  readonly ledgerRange = computed(() => {
    const total = this.ledgerRows().length;
    const start = this.ledgerPage() * PREVIEW_LEDGER_PAGE;
    return { from: total ? start + 1 : 0, to: Math.min(total, start + PREVIEW_LEDGER_PAGE), total };
  });

  constructor() {
    if (typeof matchMedia !== 'function') return;
    const narrow = matchMedia(COMPACT_QUERY);
    const sync = () => this.compact.set(narrow.matches);
    sync();
    narrow.addEventListener('change', sync);
    inject(DestroyRef).onDestroy(() => narrow.removeEventListener('change', sync));
  }

  async ngOnInit(): Promise<void> {
    try {
      await this.reports.ensureLoaded();
    } catch (err) {
      console.error('Loading trips for reports failed', err);
      this.error.set('Trips could not be loaded, so trip figures may be missing. Reload the page and try again.');
    }
  }

  private selectionKey(): string {
    const p = this.period();
    return `${p?.from}|${p?.to}|${p?.kind}|${this.transactions.version()}`;
  }

  setKind(kind: ReportPeriodKind): void {
    this.update({ kind });
  }

  update(patch: Partial<ReportPeriodSelection>): void {
    const current = this.selection();
    const changed = (Object.keys(patch) as (keyof ReportPeriodSelection)[]).some((k) => patch[k] !== current[k]);
    if (!changed) return;
    this.selection.set({ ...current, ...patch });
    this.generatedForSelection.set(false);
    this.message.set(null);
  }

  setNumber(field: 'year' | 'month' | 'quarter' | 'half', value: string): void {
    this.update({ [field]: Number(value) } as Partial<ReportPeriodSelection>);
  }

  /**
   * Generates the report and shows it. While it runs the button is disabled
   * and further clicks are ignored. Returns false when it could not.
   */
  async generate(): Promise<boolean> {
    if (this.busy() !== null) return false;
    const period = this.period();
    this.message.set(null);
    if (!period) {
      this.error.set(this.resolveError());
      return false;
    }
    const key = this.selectionKey();
    const started = Date.now();
    this.busy.set('generate');
    this.error.set(null);
    try {
      await nextPaint();
      const report = this.reports.generate(period);
      const wait = MIN_PREPARE_MS - (Date.now() - started);
      if (wait > 0) await delay(wait);
      this.report.set(report);
      this.generatedFor.set(key);
      this.generatedForSelection.set(true);
      this.dismissSnackbar();
      this.ledgerPage.set(0);
      setTimeout(() => this.reportEl()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return true;
    } catch (err) {
      console.error('Report generation failed', err);
      this.error.set('The report could not be prepared. Your data is unchanged; please try again.');
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  async download(): Promise<void> {
    if (this.busy() !== null) return;
    if (!this.canDownload()) {
      this.snackbar.set({ id: ++this.snackbarId, text: GENERATE_FIRST_MESSAGE });
      return;
    }
    const report = this.report();
    if (!report) return;
    // The PDF always has full-width A4 charts, whatever the screen size.
    const doc = this.compact() ? this.reports.document(report, this.mode()) : this.document();
    if (!doc) return;
    this.busy.set('pdf');
    this.message.set(null);
    try {
      const outcome = await this.reports.downloadPdf(doc, report.period);
      if (!outcome.ok) console.error('Report save failed', outcome.message);
      this.message.set({ kind: outcome.ok ? 'ok' : 'error', text: outcome.message });
    } catch (err) {
      console.error('PDF generation failed', err);
      this.message.set({ kind: 'error', text: 'The PDF could not be created on this device. Please try again.' });
    } finally {
      this.busy.set(null);
    }
  }

  dismissSnackbar(): void {
    this.snackbar.set(null);
  }

  setLedgerPage(page: number): void {
    this.ledgerPage.set(Math.max(0, Math.min(this.ledgerPages() - 1, page)));
    setTimeout(() => document.getElementById('statement-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  scrollToSection(id: string): void {
    document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Template helpers -----------------------------------------------------------------

  svgUrl(svg: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  /**
   * Wide tables (five or more columns, led by a name) become one small card per row on a
   * phone, so nothing scrolls sideways. Ranked tables (led by "#") stay as tables.
   */
  stackOnPhone(columns: TableColumn[]): boolean {
    return columns.length >= 5 && columns[0].label !== '#';
  }

  cellText(c: Cell): string {
    return typeof c === 'string' ? c : c.text;
  }

  rich(c: Cell): RichCell | null {
    return typeof c === 'string' ? null : c;
  }

  lines(details: LedgerDetail[]): LedgerDetail[][] {
    return ledgerLines(details);
  }

  /** Points of the small up / down / flat marker (drawn, so it matches the PDF). */
  arrowPoints(direction: Direction): string {
    return direction === 'up' ? '0,7 4,0 8,7' : direction === 'down' ? '0,0 4,7 8,0' : '0,2.5 8,2.5 8,4.5 0,4.5';
  }
}
