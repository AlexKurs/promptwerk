import { demoTasks } from "../benchmarks/catalogue";

// Mock protocol fixtures exist only in the verification suite.
export const pilotCandidates = demoTasks.map((task) => ({
  ...task, id: `fixture-pilot-${task.group}`, origin: "pilot" as const,
}));

export const mainCandidates = demoTasks.flatMap((task) =>
  Array.from({ length: 10 }, (_, index) => ({
    ...task, id: `fixture-main-${task.group}-${index}`, origin: "main" as const,
  })),
);
