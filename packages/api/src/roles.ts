/** Side-effect-free entry point for offline role provisioning and migrations. */
export { buildInterfaceRolePolicy } from './app/policy';
export { runRolePolicyBackfill } from './admin/rolePolicyCli';
