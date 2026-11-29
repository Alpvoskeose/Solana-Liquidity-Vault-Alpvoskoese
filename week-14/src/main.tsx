import { Buffer } from 'buffer';
import process from 'process';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import { App } from './App';

// Web3 modules are loaded lazily after these browser globals are available.
globalThis.Buffer ??= Buffer;
globalThis.process ??= process;

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root.');
createRoot(root).render(<App />);
