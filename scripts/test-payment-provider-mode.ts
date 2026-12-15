import assert from 'node:assert/strict';
import { hasForbiddenProductionSimulation, isPaymentProviderAdapterSupported, isSimulationPaymentEnabled } from '../server/services/paymentProviderMode';

assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'test', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'false' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ NODE_ENV: 'staging', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(isSimulationPaymentEnabled({ EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), false);
assert.equal(hasForbiddenProductionSimulation({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv), true);
assert.equal(hasForbiddenProductionSimulation({ NODE_ENV: 'production', EDOCASTI_PAYMENT_SIMULATION: 'false' } as NodeJS.ProcessEnv), false);
assert.equal(isPaymentProviderAdapterSupported({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv, 'sqlite'), true);
assert.equal(isPaymentProviderAdapterSupported({ NODE_ENV: 'development', EDOCASTI_PAYMENT_SIMULATION: 'true' } as NodeJS.ProcessEnv, 'mysql'), false);
assert.equal(isPaymentProviderAdapterSupported({ NODE_ENV: 'production' } as NodeJS.ProcessEnv, 'mysql'), false);
assert.equal(isPaymentProviderAdapterSupported({ NODE_ENV: 'development' } as NodeJS.ProcessEnv, 'sqlite'), true);

process.stdout.write('Payment provider mode tests passed: simulation requires explicit non-production opt-in and is rejected for production.\n');
