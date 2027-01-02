/**
 * Navigation, receipts (description + saving on Android/browser), the ₹2,000
 * note, itinerary date limits and the trip-assignment date check. Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Transaction } from '../models/transaction.model';
import type { Trip } from '../models/trip.model';
import { BOTTOM_NAV_ITEMS, SIDEBAR_NAV_ITEMS } from '../../layout/nav-items';
import { buildReceiptModel } from '../utilities/receipt.util';
import { blobToBase64, saveGeneratedFile } from '../utilities/file-save';
import type { FileSaveDeps } from '../utilities/file-save';
import { cleanDenominations, denominationMismatch, denominationTotal, denominationsFor } from '../utilities/denomination.util';
import {
  TRIP_START_FALLBACK_TIME,
  checkTripAssignment,
  itineraryDateAllowed,
  itineraryDateBounds,
  itineraryOutOfRange,
  tripMismatchCopy,
} from '../utilities/trip.util';

function tx(partial: Partial<Transaction> & Pick<Transaction, 'id' | 'amount' | 'date'>): Transaction {
  return { type: 'expense', category: 'Food', description: 'item', isDemo: false, createdAt: '', updatedAt: '', ...partial } as Transaction;
}

function trip(partial: Partial<Trip> = {}): Trip {
  return {
    id: 'hyd', title: 'Hyderabad Trip', startDate: '2026-12-20', status: 'active', initialCash: 0, initialOnline: 0,
    members: [], roadmap: [], memories: [], links: [], createdAt: '', updatedAt: '', ...partial,
  };
}

// ---- 1. Bottom navigation ------------------------------------------------------------------

test('nav: bottom bar is exactly Home, Dashboard, Transactions, AI, Settings', () => {
  assert.deepEqual(BOTTOM_NAV_ITEMS.map((i) => i.label), ['Home', 'Dashboard', 'Transactions', 'AI', 'Settings']);
  assert.deepEqual(BOTTOM_NAV_ITEMS.map((i) => i.route), ['/home', '/dashboard', '/transactions', '/ai-insights', '/settings']);
  assert.ok(!BOTTOM_NAV_ITEMS.some((i) => i.route === '/trips'));
});

test('nav: Trips stays reachable from the side drawer', () => {
  assert.ok(SIDEBAR_NAV_ITEMS.some((i) => i.route === '/trips' && i.label === 'Trips'));
  assert.ok(SIDEBAR_NAV_ITEMS.some((i) => i.route === '/settings'));
});

// ---- 2. Receipt description ------------------------------------------------------------------

test('receipt: description is its own labelled block, first, with long text intact', () => {
  const long = 'Dinner with the whole team after the quarterly planning meeting at the rooftop place near the office, split later';
  const m = buildReceiptModel(tx({ id: 'a', amount: 1200, date: '2026-12-21', description: `  ${long}  `, merchant: 'Rooftop Grill' }), null, '₹');
  assert.equal(m.notes[0].label, 'Description');
  assert.equal(m.notes[0].value, long);
  assert.equal(m.description, long);
  assert.equal(m.headline, 'Rooftop Grill');
});

test('receipt: headline falls back to the category; empty description says so', () => {
  const m = buildReceiptModel(tx({ id: 'b', amount: 50, date: '2026-12-21', description: '' }), null, '₹');
  assert.equal(m.headline, 'Food');
  assert.deepEqual(m.notes[0], { label: 'Description', value: 'No description' });
});

// ---- 3. Saving the receipt on Android vs the browser -----------------------------------------

const png = () => new Blob([new Uint8Array([137, 80, 78, 71, 0, 255])], { type: 'image/png' });

function deps(overrides: Partial<FileSaveDeps>): FileSaveDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    nativeAvailable: false,
    nativeSave: async (a) => {
      calls.push(`native:${a.fileName}:${a.mimeType}:${a.base64}`);
      return { location: 'downloads', displayPath: `Downloads/${a.fileName}`, fileName: a.fileName };
    },
    browserDownload: (_b, name) => {
      calls.push(`browser:${name}`);
    },
    ...overrides,
  };
}

test('receipt save: Android app writes through the native plugin to Downloads', async () => {
  const d = deps({ nativeAvailable: true });
  const out = await saveGeneratedFile(png(), 'lifeos_abc_20261221-0905.png', d);
  assert.deepEqual(out, { ok: true, via: 'native', message: 'Receipt saved to Downloads as lifeos_abc_20261221-0905.png.' });
  assert.deepEqual(d.calls, [`native:lifeos_abc_20261221-0905.png:image/png:${Buffer.from([137, 80, 78, 71, 0, 255]).toString('base64')}`]);
});

test('receipt save: Android 7–9 says where the file went instead of claiming Downloads', async () => {
  const d = deps({
    nativeAvailable: true,
    nativeSave: async (a) => ({ location: 'app', displayPath: `Android/data/com.sakethsharma.lifeos/files/Download/${a.fileName}`, fileName: a.fileName }),
  });
  const out = await saveGeneratedFile(png(), 'r.png', d);
  assert.equal(out.ok, true);
  assert.match(out.message, /Android\/data\/com\.sakethsharma\.lifeos\/files\/Download/);
  assert.doesNotMatch(out.message, /saved to Downloads/);
});

test('receipt save: a native failure is reported, never shown as success', async () => {
  const d = deps({ nativeAvailable: true, nativeSave: async () => { throw new Error('No space left'); } });
  const out = await saveGeneratedFile(png(), 'r.png', d);
  assert.equal(out.ok, false);
  assert.match(out.message, /No space left/);
});

test('receipt save: browsers keep the normal download (laptop behaviour unchanged)', async () => {
  const d = deps({});
  const out = await saveGeneratedFile(png(), 'r.png', d);
  assert.deepEqual(d.calls, ['browser:r.png']);
  assert.equal(out.ok && out.via, 'browser');
  const blocked = await saveGeneratedFile(png(), 'r.png', deps({ browserDownload: () => { throw new Error('denied'); } }));
  assert.equal(blocked.ok, false);
});

test('receipt save: base64 conversion is exact for large files', async () => {
  const bytes = new Uint8Array(200_000).map((_, i) => (i * 31) % 256);
  assert.equal(await blobToBase64(new Blob([bytes])), Buffer.from(bytes).toString('base64'));
});

// ---- 5. ₹2,000 --------------------------------------------------------------------------------

test('denominations: ₹2,000 is offered first; other INR notes unchanged', () => {
  assert.deepEqual(denominationsFor('INR'), [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1]);
});

test('denominations: totals include ₹2,000; saved breakdowns without it still work', () => {
  assert.equal(denominationTotal([{ value: 2000, count: 3 }, { value: 500, count: 1 }]), 6500);
  assert.equal(denominationMismatch([{ value: 2000, count: 1 }, { value: 100, count: 2 }], 2200), null);
  assert.match(denominationMismatch([{ value: 2000, count: 1 }], 2500) ?? '', /2,000/);
  // An older record (before ₹2,000 existed in the list).
  assert.equal(denominationTotal([{ value: 500, count: 2 }, { value: 20, count: 1 }]), 1020);
  assert.deepEqual(cleanDenominations([{ value: 500, count: 1 }, { value: 2000, count: 2 }]), [{ value: 2000, count: 2 }, { value: 500, count: 1 }]);
});

// ---- 6. Itinerary dates -----------------------------------------------------------------------

test('itinerary A: only a start date → earlier days disabled, no artificial end', () => {
  assert.deepEqual(itineraryDateBounds('2026-12-20', ''), { min: '2026-12-20', max: '' });
  assert.equal(itineraryDateAllowed('2026-12-19', '2026-12-20'), false);
  assert.equal(itineraryDateAllowed('2026-12-20', '2026-12-20'), true);
  assert.equal(itineraryDateAllowed('2027-06-01', '2026-12-20'), true);
});

test('itinerary B: start and end → only the inclusive range', () => {
  assert.deepEqual(itineraryDateBounds('2026-12-20', '2026-12-23'), { min: '2026-12-20', max: '2026-12-23' });
  assert.equal(itineraryDateAllowed('2026-12-23', '2026-12-20', '2026-12-23'), true);
  assert.equal(itineraryDateAllowed('2026-12-24', '2026-12-20', '2026-12-23'), false);
  assert.equal(itineraryDateAllowed(undefined, '2026-12-20', '2026-12-23'), true, 'undated stops are fine');
});

test('itinerary C: changing trip dates flags (never removes) stops now outside', () => {
  const stops = [{ id: '1', title: 'Charminar', date: '2026-12-20' }, { id: '2', title: 'Golconda', date: '2026-12-22' }, { id: '3', title: 'Plan', date: '' }];
  assert.deepEqual(itineraryOutOfRange(stops, '2026-12-20', '2026-12-23'), []);
  assert.deepEqual(itineraryOutOfRange(stops, '2026-12-21', '2026-12-23').map((s) => s.id), ['1']);
  assert.deepEqual(itineraryOutOfRange(stops, '2026-12-20', '2026-12-21').map((s) => s.id), ['2']);
  assert.equal(stops.length, 3);
  // An end date before the start is a separate form error; bounds ignore it.
  assert.deepEqual(itineraryDateBounds('2026-12-20', '2026-12-10'), { min: '2026-12-20', max: '' });
});

// ---- 7. Assigning a transaction to a trip ----------------------------------------------------

test('assignment: a transaction within the trip needs no confirmation and no date change', () => {
  const t = trip({ startTime: '06:00', endDate: '2026-12-23' });
  assert.deepEqual(checkTripAssignment(t, { date: '2026-12-21', time: '14:00' }), { mismatch: false });
  assert.deepEqual(checkTripAssignment(t, { date: '2026-12-23', time: '23:30' }), { mismatch: false }, 'end day is inclusive');
  assert.deepEqual(checkTripAssignment(t, { date: '2026-12-20' }), { mismatch: false }, 'date-only on the start day');
});

test('assignment: the spec example → moved to the trip start date and time', () => {
  const t = trip({ startTime: '06:00', endDate: '2026-12-23' });
  const check = checkTripAssignment(t, { date: '2026-12-18', time: '20:30' });
  assert.deepEqual(check, { mismatch: true, current: { date: '2026-12-18', time: '20:30' }, proposed: { date: '2026-12-20', time: '06:00' } });
  const copy = tripMismatchCopy(t, [{ description: 'Cab', ...(check as Extract<typeof check, { mismatch: true }>) }]);
  assert.equal(copy.title, "Transaction Date Doesn't Match Trip Dates");
  assert.equal(copy.range, '20-Dec-2026 to 23-Dec-2026');
  assert.equal(copy.lines[0], 'However, this transaction is currently dated 18-Dec-2026 at 08:30 PM.');
  assert.equal(copy.outcome, "If you continue, the transaction's date and time will be changed to 20-Dec-2026 at 06:00 AM.");
});

test('assignment: no trip start time → 12:00 AM', () => {
  const check = checkTripAssignment(trip({ endDate: '2026-12-23' }), { date: '2026-12-25', time: '10:00' });
  assert.equal(TRIP_START_FALLBACK_TIME, '00:00');
  assert.ok(check.mismatch);
  assert.deepEqual(check.mismatch && check.proposed, { date: '2026-12-20', time: '00:00' });
  assert.match(tripMismatchCopy(trip(), [{ description: 'x', ...(check as Extract<typeof check, { mismatch: true }>) }]).outcome, /12:00 AM/);
});

test('assignment: an open-ended trip only checks the start', () => {
  const t = trip({ startTime: '06:00' });
  assert.deepEqual(checkTripAssignment(t, { date: '2027-03-01', time: '09:00' }), { mismatch: false });
  assert.ok(checkTripAssignment(t, { date: '2026-12-20', time: '05:59' }).mismatch, 'before the start time on the start day');
  assert.match(tripMismatchCopy(t, []).range, /onwards/);
});

test('assignment: dates stay calendar values in any time zone (no UTC day shift)', () => {
  const original = process.env.TZ;
  try {
    for (const tz of ['Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
      process.env.TZ = tz;
      const t = trip({ endDate: '2026-12-23' });
      assert.deepEqual(checkTripAssignment(t, { date: '2026-12-20', time: '00:00' }), { mismatch: false }, tz);
      assert.deepEqual(checkTripAssignment(t, { date: '2026-12-23', time: '23:59' }), { mismatch: false }, tz);
      const out = checkTripAssignment(t, { date: '2026-12-19', time: '23:59' });
      assert.deepEqual(out.mismatch && out.proposed, { date: '2026-12-20', time: '00:00' }, tz);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('assignment: several transactions are listed, with one shared outcome', () => {
  const t = trip({ endDate: '2026-12-23' });
  const items = ['2026-12-01', '2026-12-30'].map((date, i) => {
    const c = checkTripAssignment(t, { date }) as Extract<ReturnType<typeof checkTripAssignment>, { mismatch: true }>;
    return { description: `T${i}`, current: c.current, proposed: c.proposed };
  });
  const copy = tripMismatchCopy(t, items);
  assert.equal(copy.lines.length, 2);
  assert.equal(copy.lines[0], 'T0: 01-Dec-2026');
  assert.match(copy.outcome, /these 2 transactions will be moved to 20-Dec-2026 at 12:00 AM/);
});


// ---- Chart tooltips stay on screen ----------------------------------------------------------

import { tooltipPosition } from '../../shared/components/chart/tooltip-position';

test('tooltip: with room, it sits right of and below the point (ECharts default, desktop unchanged)', () => {
  const at = tooltipPosition({ point: [100, 80], size: [120, 60], chartOffset: [300, 200], viewport: [1440, 900] });
  assert.deepEqual(at, [120, 100]);
});

test('tooltip: flips left near the right edge and above near the bottom edge', () => {
  // Phone 360×640, chart 328 wide at x=16; point near the chart's right/bottom.
  const [x, y] = tooltipPosition({ point: [310, 260], size: [140, 64], chartOffset: [16, 330], viewport: [360, 640] });
  assert.equal(x, 310 - 20 - 140, 'opposite side horizontally');
  assert.equal(y, 260 - 20 - 64, 'opposite side vertically');
  assert.ok(16 + x >= 8 && 16 + x + 140 <= 352, 'fully inside the viewport');
});

test('tooltip: near the left and top edges it stays on the visible side', () => {
  const [x, y] = tooltipPosition({ point: [4, 2], size: [140, 64], chartOffset: [16, 70], viewport: [360, 640] });
  assert.equal(x, 24);
  assert.equal(y, 22);
});

test('tooltip: too wide for either side → centred on the point and clamped inside the viewport', () => {
  const margin = 8;
  for (const px of [0, 60, 160, 300]) {
    const [x] = tooltipPosition({ point: [px, 100], size: [220, 64], chartOffset: [16, 100], viewport: [320, 640] });
    assert.ok(16 + x >= margin, `left edge visible for point ${px}`);
    assert.ok(16 + x + 220 <= 320 - margin, `right edge visible for point ${px}`);
  }
  // Wider than the viewport itself: pinned to the left margin (max-width keeps it from exceeding the screen).
  assert.equal(tooltipPosition({ point: [50, 50], size: [400, 40], chartOffset: [16, 100], viewport: [320, 640] })[0], margin - 16);
});

test('tooltip: a chart scrolled partly off screen still shows the tooltip inside the viewport', () => {
  const [, y] = tooltipPosition({ point: [100, 20], size: [120, 60], chartOffset: [16, -40], viewport: [360, 640] });
  assert.ok(-40 + y >= 8);
});

// ---- Trips never overlap ----------------------------------------------------------------------

import { findOverlappingTrips, formatDayMonShortYear, formatTripRange, tripsOverlap } from '../utilities/trip.util';

test('trip overlap: whole days without times; the next trip can start the following day', () => {
  const a = { startDate: '2026-12-01', endDate: '2026-12-10' };
  assert.equal(tripsOverlap(a, { startDate: '2026-12-11', endDate: '2026-12-15' }), false, 'next day: fine');
  assert.equal(tripsOverlap(a, { startDate: '2026-12-10', endDate: '2026-12-15' }), true, 'same boundary day without times: overlap');
  assert.equal(tripsOverlap(a, { startDate: '2026-11-20', endDate: '2026-12-01' }), true, 'touching the start day: overlap');
  assert.equal(tripsOverlap(a, { startDate: '2026-12-03', endDate: '2026-12-04' }), true, 'inside');
  assert.equal(tripsOverlap(a, { startDate: '2026-11-01', endDate: '2026-12-31' }), true, 'around');
});

test('trip overlap: with times, a trip may start later on the day the previous one ended — but not at the same moment', () => {
  const a = { startDate: '2026-12-01', endDate: '2026-12-10', endTime: '10:00' };
  assert.equal(tripsOverlap(a, { startDate: '2026-12-10', startTime: '10:01' }), false, 'an open-ended trip starting after a ended');
  assert.equal(tripsOverlap(a, { startDate: '2026-12-10', startTime: '10:01', endDate: '2026-12-12' }), false);
  assert.equal(tripsOverlap(a, { startDate: '2026-12-10', startTime: '10:00', endDate: '2026-12-12' }), true, 'touching at the same minute overlaps');
});

test('trip overlap: trips without an end date run on; earlier completed trips never conflict with them', () => {
  const active = { startDate: '2026-12-01' };
  assert.equal(tripsOverlap(active, { startDate: '2027-03-01', endDate: '2027-03-05' }), true, 'an active open-ended trip blocks later trips');
  assert.equal(tripsOverlap(active, { startDate: '2026-11-01', endDate: '2026-11-30' }), false, 'a trip that ended before it started is fine');
  assert.equal(tripsOverlap({ startDate: '2026-12-05' }, { startDate: '2026-12-09' }), true, 'two open-ended trips always overlap');
});

test('trip overlap: every conflicting trip is found (same destination told apart by dates); the edited trip is excluded', () => {
  const goa1 = trip({ id: 'g1', title: 'Goa', startDate: '2026-01-05', endDate: '2026-01-10' });
  const goa2 = trip({ id: 'g2', title: 'Goa', startDate: '2026-06-05', endDate: '2026-06-10' });
  const ooty = trip({ id: 'o', title: 'Ooty', startDate: '2026-06-12', endDate: '2026-06-14' });
  const all = [ooty, goa2, goa1];

  assert.deepEqual(findOverlappingTrips(all, { startDate: '2026-06-08', endDate: '2026-06-13' }).map((t) => t.id), ['g2', 'o'], 'multiple conflicts, earliest first');
  assert.deepEqual(findOverlappingTrips(all, { startDate: '2026-06-11', endDate: '2026-06-11' }), [], 'the gap between two trips is free');
  assert.deepEqual(findOverlappingTrips(all, { startDate: '2026-06-06', endDate: '2026-06-09' }, 'g2').map((t) => t.id), [], 'editing a trip never conflicts with itself');
  assert.deepEqual(findOverlappingTrips(all, { startDate: '2026-06-06', endDate: '2026-06-12' }, 'g2').map((t) => t.id), ['o'], 'an edit that runs into another trip is caught');
  assert.notEqual(formatTripRange(goa1), formatTripRange(goa2), 'same destination, distinguishable by dates');
});

test('trip labels: DD-MMM-YY → DD-MMM-YY, or → Present without an end date', () => {
  assert.equal(formatDayMonShortYear('2026-12-17'), '17-Dec-26');
  assert.equal(formatDayMonShortYear('2030-01-03'), '03-Jan-30');
  assert.equal(formatDayMonShortYear('nope'), '');
  assert.equal(formatTripRange({ startDate: '2026-12-17', endDate: '2026-12-20' }), '17-Dec-26 → 20-Dec-26');
  assert.equal(formatTripRange({ startDate: '2026-12-17' }), '17-Dec-26 → Present');
});
