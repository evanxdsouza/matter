// How many of the first unit in each group one of these is.
const KINDS = {
  Length: {
    millimetres: 0.001,
    centimetres: 0.01,
    metres: 1,
    kilometres: 1000,
    inches: 0.0254,
    feet: 0.3048,
    yards: 0.9144,
    miles: 1609.344
  },
  Weight: {
    grams: 0.001,
    kilograms: 1,
    tonnes: 1000,
    ounces: 0.028349523125,
    pounds: 0.45359237,
    stone: 6.35029318
  },
  Volume: {
    millilitres: 0.001,
    litres: 1,
    "cubic metres": 1000,
    "US teaspoons": 0.00492892159375,
    "US tablespoons": 0.01478676478125,
    "US cups": 0.2365882365,
    "US gallons": 3.785411784,
    "UK pints": 0.56826125
  },
  Area: {
    "square metres": 1,
    hectares: 10000,
    "square kilometres": 1000000,
    "square feet": 0.09290304,
    acres: 4046.8564224
  },
  Speed: {
    "metres a second": 3600,
    "kilometres an hour": 1000,
    "miles an hour": 1609.344,
    knots: 1852
  },
  Time: {
    seconds: 1,
    minutes: 60,
    hours: 3600,
    days: 86400,
    weeks: 604800
  },
  Data: {
    bytes: 1,
    kilobytes: 1000,
    megabytes: 1000000,
    gigabytes: 1000000000,
    terabytes: 1000000000000
  }
};
const DEGREES = { celsius: [(n) => n, (c) => c], fahrenheit: [(f) => ((f - 32) * 5) / 9, (c) => (c * 9) / 5 + 32], kelvin: [(k) => k - 273.15, (c) => c + 273.15] };

function run({ inputs, config, state }) {
  const from = state.from ?? config.from;
  const kind = Object.values({ ...KINDS, Temperature: DEGREES }).find((k) => Object.hasOwn(k, from));
  const fits = Object.keys(kind);
  const asked = state.to ?? config.to;
  const to = fits.includes(asked) ? asked : fits.find((u) => u !== from);
  const amount = state.amount ?? config.amount;
  const n = inputs.value ?? amount;
  const raw = kind === DEGREES ? DEGREES[to][1](DEGREES[from][0](n)) : (n * kind[from]) / kind[to];
  const result = Number(raw.toPrecision(10));
  return { state: { amount, from, to, fits }, outputs: { result, text: `${n} ${from} = ${result} ${to}` } };
}
