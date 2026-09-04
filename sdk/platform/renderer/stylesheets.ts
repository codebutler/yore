// Renderer-neutral stylesheet resources.
//
// GUI code can describe a stylesheet and register rules without knowing how
// the active renderer stores or adopts it. A renderer installs the two small
// capabilities below; the default capabilities deliberately do nothing so
// pure GUI models remain usable in headless environments.

export interface StyleSheetResource {
  readonly id: string;
  readonly cssText?: string;
}

export interface StyleRuleSink {
  insert(resource: StyleSheetResource, rule: string): void;
}

export interface StyleResourceHost {
  adopt(resources: readonly StyleSheetResource[]): void;
}

const rules = new Map<StyleSheetResource, string[]>();
let ruleSink: StyleRuleSink = { insert: () => {} };
const pendingResources = new Set<StyleSheetResource>();
let resourceHost: StyleResourceHost = {
  adopt(resources) {
    for (const resource of resources) pendingResources.add(resource);
  },
};

export function createStyleSheetResource(id: string, cssText?: string): StyleSheetResource {
  return Object.freeze(cssText === undefined ? { id } : { id, cssText });
}

export function registerStyleRule(resource: StyleSheetResource, rule: string): void {
  let resourceRules = rules.get(resource);
  if (!resourceRules) {
    resourceRules = [];
    rules.set(resource, resourceRules);
  }
  if (resourceRules.includes(rule)) return;
  resourceRules.push(rule);
  ruleSink.insert(resource, rule);
}

export function registeredStyleRules(resource: StyleSheetResource): readonly string[] {
  return rules.get(resource) ?? [];
}

export function setStyleRuleSink(next: StyleRuleSink): void {
  ruleSink = next;
  for (const [resource, resourceRules] of rules) {
    for (const rule of resourceRules) ruleSink.insert(resource, rule);
  }
}

export function adoptStyleSheetResources(resources: readonly StyleSheetResource[]): void {
  resourceHost.adopt(resources);
}

export function setStyleResourceHost(next: StyleResourceHost): void {
  resourceHost = next;
  if (pendingResources.size) {
    const resources = [...pendingResources];
    pendingResources.clear();
    resourceHost.adopt(resources);
  }
}
