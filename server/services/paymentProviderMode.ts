export function isSimulationPaymentEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['development', 'test'].includes(String(env.NODE_ENV || '').trim().toLowerCase()) &&
    env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}

export function hasForbiddenProductionSimulation(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' && env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}

/**
 * The current provider settlement implementation writes to the application-state
 * ledger. MySQL fee obligations/payments use a separate relational repository,
 * so payment settlement on MySQL remains disabled until both ledgers are unified.
 */
export function isPaymentProviderAdapterSupported(
  env: NodeJS.ProcessEnv,
  adapter: string
): boolean {
  const normalizedAdapter = String(adapter || '').trim().toLowerCase();
  if (isSimulationPaymentEnabled(env)) {
    return normalizedAdapter === 'sqlite' || normalizedAdapter === 'json';
  }
  return normalizedAdapter !== 'mysql';
}
