// Dashboard model: an illustrative OEJN year built on the departures observed on 1 Oct 2026.
// Base fuel and residents per departure come from the recorded flights by class (narrowbody / widebody), so every
// widebody type counts with its own fuel (A330, B787, B777 ...), not as a B777-300ER.
// The two levers use deltas: fleet = the same recorded A320 tracks flown by an A320neo (OpenAP, Copilot engine data);
// runway balance = 34L minus 34C for the same exit in the simulated published-route catalogue (A320 / A20N).
export const BASIS = {
  departuresPerDay: 425,
  daysPerMonth: 30.4,
  daysPerYear: 365,
  runwaySplit: { '34C': 0.88, '34L': 0.12 },
  co2PerKgFuel: 3.16,
  runwayShare: 0.2,
  sansTarget: 0.30,
};

const NEO = new Set(['A20N', 'A21N', 'A19N', 'B38M', 'B39M', 'B37M']);
const GROUPS = [['BOMOX', 'DATAP', 'EGREP', 'ISLAM', 'MIGDA'], ['EGPOB', 'RIBAM'], ['KAROX']];
const exitOf = (r) => r.sid.split(' ')[0];

function lookup(index) {
  const map = new Map();
  for (const r of index.scenarios) map.set(`${r.runway}|${exitOf(r)}|${r.aircraft}`, r);
  return map;
}

// Aggregates from the Copilot's observed.json (1 Oct 2026, 80% MTOW, ERA5 wind, brake release to 10,000 ft).
export function observedBasis(obs) {
  const cls = Object.fromEntries(obs.tables.cls.map((r) => [r.cls, r]));
  const fuel = (c) => obs.classes[c].fuel.fuel_80 / obs.classes[c].fuel.n;
  const n = (c) => obs.classes[c].fuel.n;
  const narrowTypes = obs.tables.icao_type.filter((r) => !['A332', 'A333', 'A339', 'A359', 'A388', 'B744', 'B77L', 'B77W', 'B788', 'B789', 'B78X'].includes(r.icao_type));
  const neo = narrowTypes.filter((r) => NEO.has(r.icao_type)).reduce((a, r) => a + r.departures, 0);
  const all = narrowTypes.reduce((a, r) => a + r.departures, 0);
  const a = obs.swaps.A320.fuel;
  return {
    nN: n('narrowbody'), nW: n('widebody'),
    fuelN: fuel('narrowbody'), fuelW: fuel('widebody'),
    resN: cls.narrowbody.residents_lamax65_mean, resW: cls.widebody.residents_lamax65_mean,
    nA320: a.n, dFuelA320: (a.swap_fuel_80 - a.fuel_80) / a.n,
    neoShareN: neo / all,
  };
}

// Mean over exits and runways (observed split) of catalogue values for one aircraft.
function catMean(rec, index, ac, key, runways) {
  const exits = [...new Set(index.scenarios.map(exitOf))];
  let s = 0, w = 0;
  for (const [rwy, share] of Object.entries(runways)) for (const ex of exits) {
    const r = rec.get(`${rwy}|${ex}|${ac}`);
    if (!r) throw new Error(`no scenario for ${rwy} ${ex} ${ac}`);
    s += share * key(r); w += share;
  }
  return s / w;
}

export function buildModel(index, levers, ob, basis = BASIS) {
  if (!ob) throw new Error('observed basis missing');
  const rec = lookup(index);
  const N = ob.nN + ob.nW, k = basis.departuresPerDay / N;
  const fuelR = (r) => r.to10k.fuel_kg, resR = (r) => r.residents['65'];
  const d34 = (ac, key) => catMean(rec, index, ac, key, { '34L': 1 }) - catMean(rec, index, ac, key, { '34C': 1 });
  const baseFuel = k * (ob.nN * ob.fuelN + ob.nW * ob.fuelW);
  const baseRes = (ob.nN * ob.resN + ob.nW * ob.resW) / N;
  // fleet: every A320 (ceo) becomes an A320neo on the same tracks
  const fleetFuel = levers.fleet ? k * ob.nA320 * ob.dFuelA320 : 0;
  const fleetRes = levers.fleet ? (ob.nA320 / N) * (catMean(rec, index, 'A20N', resR, basis.runwaySplit) - catMean(rec, index, 'A320', resR, basis.runwaySplit)) : 0;
  // runway balance: a share of 34C narrowbodies use 34L for the same exit
  let runFuel = 0, runRes = 0;
  if (levers.runway) {
    const moved = ob.nN * basis.runwaySplit['34C'] * basis.runwayShare;            // per observed day
    const neo = Math.min(1, ob.neoShareN + (levers.fleet ? ob.nA320 / ob.nN : 0));  // A320s are neo after the fleet lever
    const df = (1 - neo) * d34('A320', fuelR) + neo * d34('A20N', fuelR);
    const dr = (1 - neo) * d34('A320', resR) + neo * d34('A20N', resR);
    runFuel = k * moved * df;
    runRes = (moved / N) * dr;
  }
  const fuelKg = baseFuel + fleetFuel + runFuel;
  const c = basis.co2PerKgFuel;
  return {
    perDay: { departures: basis.departuresPerDay, fuelKg, co2Kg: fuelKg * c, res65PerDep: baseRes + fleetRes + runRes },
    base: { fuelKg: baseFuel, co2Kg: baseFuel * c, res65PerDep: baseRes },
    savings: { fleetCo2Kg: fleetFuel ? -fleetFuel * c : 0, runwayCo2Kg: runFuel ? -runFuel * c : 0, nightCo2Kg: 0 },
    goalShare: (baseFuel - fuelKg) / baseFuel / basis.sansTarget,
  };
}

export function scale(perDay, period) {
  const k = period === 'year' ? BASIS.daysPerYear : period === 'month' ? BASIS.daysPerMonth : 1;
  return { ...perDay, departures: perDay.departures * k, fuelKg: perDay.fuelKg * k, co2Kg: perDay.co2Kg * k };
}

export function runwayTable(index, aircraft) {
  const rec = lookup(index);
  return GROUPS.map((exits) => {
    const side = (rwy) => {
      const v = exits.map((ex) => {
        const r = rec.get(`${rwy}|${ex}|${aircraft}`);
        if (!r) throw new Error(`no scenario for ${rwy} ${ex} ${aircraft}`);
        return { fuelKg: r.to10k.fuel_kg, res65: r.residents['65'] };
      });
      if (v.some((x) => x.fuelKg !== v[0].fuelKg || x.res65 !== v[0].res65)) {
        throw new Error(`exits ${exits.join(',')} do not share values on ${rwy} ${aircraft}`);
      }
      return v[0];
    };
    const c = side('34C');
    const l = side('34L');
    const lBetter = l.fuelKg < c.fuelKg && l.res65 < c.res65;
    const cBetter = c.fuelKg < l.fuelKg && c.res65 < l.res65;
    const verdict = lBetter ? '34L better on both' : cBetter ? '34C better on both' : 'fuel vs residents';
    return { group: exits[0], exits, c, l, verdict };
  });
}
