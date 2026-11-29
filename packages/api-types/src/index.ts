/** Types generated from serverapp/openapi.yaml. Run `bun run gen` after changing the contract. */
import type { components, operations, paths } from "./generated/schema";

export type { components, operations, paths };
export type Schemas = components["schemas"];
export type Assessment = Schemas["Assessment"];
export type AssessmentSummary = Schemas["AssessmentSummary"];
export type AssessmentRequest = Schemas["AssessmentRequest"];
export type Vessel = Schemas["Vessel"];
export type VesselSummary = Schemas["VesselSummary"];
export type EvidenceItem = Schemas["EvidenceItem"];
export type Problem = Schemas["Problem"];
export type ServiceStatus = Schemas["ServiceStatus"];
export type Source = Schemas["Source"];
export type Scene = Schemas["Scene"];
export type DemoScenario = Schemas["DemoScenario"];
