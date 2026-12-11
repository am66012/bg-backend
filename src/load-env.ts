import { config } from 'dotenv';
import { resolve } from 'path';

// Parent of src/ (ts-node) and of dist/ (compiled output) is the backend root.
config({ path: resolve(__dirname, '..', '.env') });
