const word = (v) => (typeof v === "string" ? v : "");

function run({ inputs }) {
  const a = inputs.article;
  if (!a) return { outputs: { title: "Pick an article", date: "", text: "", link: "" } };
  return { outputs: { title: word(a.title), date: word(a.date), link: word(a.link), text: word(a.text) || "This feed gives only the title. The address below has the rest." } };
}
