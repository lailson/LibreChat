/** Side-effect-free entry point for offline role provisioning and migrations. */
export { buildInterfaceRolePolicy, assertBootRolePolicy } from './app/policy';
export { runRolePolicyBackfill } from './admin/rolePolicyCli';
export { isEnabled } from './utils/common';
