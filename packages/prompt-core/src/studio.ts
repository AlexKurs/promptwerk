import { sourceSchema, type Source } from "@promptwerk/domain";
import { taskTypeLabels, taskTypeSchema } from "@promptwerk/domain/product";
import { renderStructured } from "./render";
export function renderStudio(
  source: Source,
  taskType: unknown,
  outputFormat: string,
) {
  const parsed = sourceSchema.parse(source),
    type = taskTypeSchema.parse(taskType);
  return [
    `## Aufgabe\n${taskTypeLabels[type]}`,
    renderStructured(parsed),
    ...(outputFormat ? [`## Gewünschtes Ausgabeformat\n${outputFormat}`] : []),
  ].join("\n\n");
}
