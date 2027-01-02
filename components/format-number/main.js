const shift = (n, by) => {
  const [digits, power = "0"] = String(n).split("e");
  return Number(`${digits}e${Number(power) + by}`); // moving the point this way doesn't pick up floating dust
};
const WAYS = { "To the nearest": (n) => Math.sign(n) * Math.round(Math.abs(n)), Up: Math.ceil, Down: Math.floor };

function run({ inputs, config }) {
  const n = inputs.value;
  if (n === null) return { outputs: { text: "", rounded: null } };
  const rounded = shift(WAYS[config.round](shift(n, config.decimals)), -config.decimals) || 0;
  const size = Math.abs(rounded);
  let text = size >= 1e21 ? String(size) : size.toFixed(config.decimals);
  if (config.commas && size < 1e21) text = text.replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ","));
  return { outputs: { text: `${rounded < 0 ? "-" : ""}${config.before}${text}${config.after}`, rounded } };
}
