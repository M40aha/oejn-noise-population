import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildModel, observedBasis, scale, runwayTable, BASIS } from './dashboard-model.mjs';

const idx = JSON.parse(readFileSync(new URL('../../../map2-copilot/scenarios/index.json', import.meta.url), 'utf8'));
const ob = observedBasis(JSON.parse(readFileSync(new URL('../../site/data/observed.json', import.meta.url), 'utf8')));
const R = Math.round;

test('observed basis: every widebody type with its own fuel', () => {
  assert.equal(ob.nN, 135);
  assert.equal(ob.nW, 72);
  assert.equal(R(ob.fuelW), 1780);           // A330, B787, B777 ... on recorded tracks, not all B777-300ER
  assert.equal(R(ob.fuelN), 484);
  assert.equal(ob.nA320, 49);
});

test('baseline', () => {
  const m = buildModel(idx, { fleet: false, runway: false }, ob);
  assert.equal(R(m.perDay.departures), 425);
  assert.equal(R(m.perDay.fuelKg), R(425 / 207 * (65406.8 + 128140)));
  assert.equal(m.goalShare, 0);
  assert.equal(m.savings.fleetCo2Kg, 0);
  assert.equal(m.savings.runwayCo2Kg, 0);
});

test('fleet only = recorded A320 tracks flown by A320neo', () => {
  const m = buildModel(idx, { fleet: true, runway: false }, ob);
  assert.equal(R(m.base.fuelKg - m.perDay.fuelKg), R(425 / 207 * (27416.9 - 17727.1)));
  assert.ok(m.savings.fleetCo2Kg > 0);
  assert.equal(m.savings.runwayCo2Kg, 0);
});

test('runway only', () => {
  const m = buildModel(idx, { fleet: false, runway: true }, ob);
  assert.ok(m.savings.runwayCo2Kg > 0);
  assert.equal(m.savings.fleetCo2Kg, 0);
});

test('both: savings add up', () => {
  const m = buildModel(idx, { fleet: true, runway: true }, ob);
  const saved = m.base.co2Kg - m.perDay.co2Kg;
  assert.ok(Math.abs(m.savings.fleetCo2Kg + m.savings.runwayCo2Kg - saved) < 1e-6);
  assert.equal(m.savings.nightCo2Kg, 0);
  assert.ok(m.goalShare > 0 && m.goalShare < 1);
});

test('missing observed basis is an error', () => {
  assert.throws(() => buildModel(idx, { fleet: false, runway: false }));
});

test('scale', () => {
  const m = buildModel(idx, { fleet: false, runway: false }, ob);
  assert.ok(Math.abs(scale(m.perDay, 'year').departures - 425 * 365) < 1e-6);
  assert.ok(Math.abs(scale(m.perDay, 'month').fuelKg - m.perDay.fuelKg * BASIS.daysPerMonth) < 1e-6);
  assert.equal(scale(m.perDay, 'day').fuelKg, m.perDay.fuelKg);
});

test('runwayTable', () => {
  const a = runwayTable(idx, 'A320');
  assert.equal(a.length, 3);
  assert.deepEqual(a.map((r) => r.exits), [['BOMOX', 'DATAP', 'EGREP', 'ISLAM', 'MIGDA'], ['EGPOB', 'RIBAM'], ['KAROX']]);
  assert.ok(a.every((r) => r.verdict === '34L better on both'));
  assert.ok(runwayTable(idx, 'B77W').every((r) => r.verdict === 'fuel vs residents'));
  assert.ok(runwayTable(idx, 'A20N').every((r) => r.verdict === 'fuel vs residents'));
});
