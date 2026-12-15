export function isSimulationPaymentEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['development', 'test'].includes(String(env.NODE_ENV || '').trim().toLowerCase()) &&
    env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}

export function hasForbiddenProductionSimulation(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' && env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}

/**
 * Live Paystack settlement on MySQL uses the transactional relational fee ledger.
 * Local simulation remains restricted to SQLite/JSON development state stores.
 */
export function isPaymentProviderAdapterSupported(
  env: NodeJS.ProcessEnv,
  adapter: string
): boolean {
  const normalizedAdapter = String(adapter || '').trim().toLowerCase();
  if (isSimulationPaymentEnabled(env)) {
    return normalizedAdapter === 'sqlite' || normalizedAdapter === 'json';
  }
  return ['mysql', 'sqlite', 'json'].includes(normalizedAdapter);
}
