import assert from 'node:assert/strict';
import { hasForbiddenProductionSimulation, isSimulationPaymentEnabled } from '../server/services/paymentProviderMode';

assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'test', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'false' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'staging', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(hasForbiddenProductionSimulation({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(hasForbiddenProductionSimulation({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'false' } as NodeJS.ProcessEnv), false);

process.stdout.write('Payment provider mode tests passed: simulation requires explicit non-production opt-in and is rejected for production.\n');
