import { sourceSchema, type Source } from "@promptwerk/domain";
export function inventory(input: Source) {
  const s = sourceSchema.parse(input);
  const rows: [string, string, string][] = [
    ["context.goals", "Projektziele", s.context.goals],
    ["context.stack", "Technischer Stack", s.context.stack],
    ["context.interfaces", "Schnittstellen", s.context.interfaces],
    ["context.quality", "Qualitätsziele", s.context.quality],
    ["context.constraints", "Projektgrenzen", s.context.constraints],
    ["requirement.type", "Anforderungstyp", s.requirement.type],
    ["requirement.original", "Originalanforderung", s.requirement.original],
    ["requirement.actor", "Als", s.requirement.actor],
    ["requirement.action", "Möchte ich", s.requirement.action],
    ["requirement.benefit", "Damit", s.requirement.benefit],
    ["requirement.inputs", "Eingaben", s.requirement.inputs],
    ["requirement.outputs", "Ausgaben", s.requirement.outputs],
    ["requirement.constraints", "Einschränkungen", s.requirement.constraints],
    ["requirement.acceptance", "Akzeptanzkriterien", s.requirement.acceptance],
    ["requirement.questions", "Offene Fragen", s.requirement.questions],
    ["requirement.examples", "Beispiele", s.requirement.examples],
    ["requirement.visibleCode", "Sichtbarer Code", s.requirement.visibleCode],
    ...s.instructions.map(
      (i, n) =>
        [`instruction.${n}`, `${i.name} (${i.category})`, i.text] as [
          string,
          string,
          string,
        ],
    ),
  ];
  return rows
    .filter(([, , text]) => text !== "")
    .map(([key, label, text]) => ({ key, label, text }));
}
export function renderStructured(input: Source) {
  return inventory(input)
    .map((i) => `## ${i.label}\n${i.text}`)
    .join("\n\n");
}
export function renderProse(input: Source) {
  return inventory(input)
    .map((i) => `Für ${i.label} gilt: ${i.text}`)
    .join(" ");
}
