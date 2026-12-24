import { registerApplicationPersistenceContracts } from './application-persistence.contract.js';
import { B4ApplicationPersistenceFake } from '../helpers/b4-application-persistence-fake.js';

registerApplicationPersistenceContracts(() => new B4ApplicationPersistenceFake());
