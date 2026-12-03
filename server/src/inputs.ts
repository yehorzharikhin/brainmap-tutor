import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GoalSchema,
  LevelSchema,
  PriorsSchema,
  ProfileSchema,
  type Goal,
  type Priors,
  type Profile,
} from '@brain/core';
import { parse } from 'yaml';
import { z } from 'zod';

/** goals.yaml: targets are written as a `topic: level` map for readability. */
const GoalsFileSchema = z.object({
  goals: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        priority: z.number().min(0).max(1).default(0.5),
        deadline: z.string().nullable().default(null),
        active: z.boolean().default(true),
        targets: z.record(z.string(), LevelSchema),
      }),
    )
    .default([]),
});

export interface LearnerInputs {
  priors: Priors;
  goals: Goal[];
  profile: Profile;
}

function readYaml(dir: string, name: string): unknown {
  const file = join(dir, name);
  if (!existsSync(file)) return {};
  try {
    return parse(readFileSync(file, 'utf8')) ?? {};
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}

function parseWith<T>(schema: z.ZodType<T>, data: unknown, file: string): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const detail = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`${file}: ${detail}`);
  }
  return result.data;
}

/** Reads priors.yaml, goals.yaml and profile.yaml; missing files mean defaults. */
export function loadInputs(dir: string): LearnerInputs {
  const priors = parseWith(PriorsSchema, readYaml(dir, 'priors.yaml'), 'priors.yaml');
  const goalsFile = parseWith(GoalsFileSchema, readYaml(dir, 'goals.yaml'), 'goals.yaml');
  const profile = parseWith(ProfileSchema, readYaml(dir, 'profile.yaml'), 'profile.yaml');
  const goals = goalsFile.goals.map(({ targets, ...g }) =>
    GoalSchema.parse({
      ...g,
      targetTopics: Object.entries(targets).map(([topicId, level]) => ({ topicId, level })),
    }),
  );
  return { priors, goals, profile };
}
