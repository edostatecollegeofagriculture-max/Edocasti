export function isSimulationPaymentEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' && env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}

export function hasForbiddenProductionSimulation(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' && env.EDOCASTI_PAYMENT_SIMULATION === 'true';
}
