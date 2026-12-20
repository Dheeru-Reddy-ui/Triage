/**
 * Models of the BTP artifacts M6 governs (plan P11): an MTA descriptor, an OData service's EDMX
 * metadata and a CAP model in CDS. The ingest package reads them from files; the MTA diff and the
 * OData contract diff read them here.
 */

/** An MTA descriptor (`mta.yaml`): modules, resources and what they require and provide. */
export interface MtaDependency {
  name: string;
  parameters?: Record<string, unknown> | undefined;
  properties?: Record<string, unknown> | undefined;
}

export interface MtaModule {
  name: string;
  type: string;
  path?: string | undefined;
  requires: MtaDependency[];
  provides: MtaDependency[];
  parameters: Record<string, unknown>;
  buildParameters: Record<string, unknown>;
}

export interface MtaResource {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  properties: Record<string, unknown>;
  requires: MtaDependency[];
}

export interface MtaModel {
  id: string;
  version: string;
  schemaVersion: string;
  description?: string | undefined;
  parameters: Record<string, unknown>;
  modules: MtaModule[];
  resources: MtaResource[];
}

/** An OData contract from EDMX metadata, V2 or V4. */
export interface EdmProperty {
  name: string;
  type: string;
  nullable: boolean;
  maxLength?: string | undefined;
  precision?: string | undefined;
  scale?: string | undefined;
}

export interface EdmEntityType {
  /** Qualified: Namespace.Name. */
  name: string;
  key: string[];
  properties: EdmProperty[];
  navigation: Array<{ name: string; target?: string | undefined }>;
}

export interface EdmOperation {
  name: string;
  kind: "function" | "action" | "functionImport" | "actionImport";
  parameters: EdmProperty[];
  returnType?: string | undefined;
  httpMethod?: string | undefined;
}

export interface EdmxModel {
  /** OData version: "2.0" for EDMX 1.0, "4.0" for EDMX 4.0. */
  odataVersion: string;
  namespaces: string[];
  entityTypes: EdmEntityType[];
  complexTypes: Array<{ name: string; properties: EdmProperty[] }>;
  entitySets: Array<{ name: string; entityType: string }>;
  operations: EdmOperation[];
}

/** A CAP model in CDS: namespace, `using`, services and their entities, entities, aspects, types. */
export interface CdsElement {
  name: string;
  key: boolean;
  /** Type name; `Association`/`Composition` for relations. */
  type: string;
  /** Length, or precision and scale: `String(1024)` → [1024], `Decimal(16,3)` → [16, 3]. */
  args?: number[] | undefined;
  /** Relation target. */
  target?: string | undefined;
  many?: boolean | undefined;
  /** `not null` (keys are never null either). */
  notNull?: boolean | undefined;
  virtual?: boolean | undefined;
}

/** A column of a projection's select list: `*`, `a`, `a.b as c`, `key x`, `expr as y : String(3)`. */
export interface CdsColumn {
  /** The element or path it selects; undefined for an expression. */
  ref?: string | undefined;
  alias?: string | undefined;
  key?: boolean | undefined;
  /** A declared type (`as y : String(3)`), and `redirected to` targets. */
  type?: string | undefined;
  args?: number[] | undefined;
  target?: string | undefined;
}

export interface CdsOperation {
  name: string;
  kind: "action" | "function";
  parameters: CdsElement[];
  returns?: string | undefined;
}

export interface CdsEntity {
  /** Qualified by the namespace, and by the service for service entities. */
  name: string;
  /** `projection on X` / `select from X`. */
  projectionOf?: string | undefined;
  /** Aspects after `:`, e.g. managed, cuid. */
  includes: string[];
  elements: CdsElement[];
  /** Bound action and function names. */
  actions: string[];
  /** Bound actions and functions with their parameters (P11). */
  operations?: CdsOperation[] | undefined;
  /** A projection's select list; absent when the projection takes every element. */
  columns?: CdsColumn[] | undefined;
  /** The select list includes `*`. */
  wildcard?: boolean | undefined;
  /** `excluding { … }`. */
  excluding?: string[] | undefined;
  /** An `aspect`, not an entity. */
  aspect?: boolean | undefined;
}

export interface CdsService {
  name: string;
  entities: CdsEntity[];
  /** Unbound actions and functions (P11). */
  operations?: CdsOperation[] | undefined;
}

export interface CdsModel {
  namespace?: string | undefined;
  using: Array<{ names: string[]; from?: string | undefined; aliases?: Record<string, string> | undefined }>;
  entities: CdsEntity[];
  services: CdsService[];
  types: Array<{ name: string; type: string; args?: number[] | undefined }>;
}
