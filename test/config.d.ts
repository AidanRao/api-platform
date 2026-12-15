import "vitest";

declare module "vitest" {
  export interface ProvidedContext { adsMigration: string[]; segmentMigration: string[] }
}
