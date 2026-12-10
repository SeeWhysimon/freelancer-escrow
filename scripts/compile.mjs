import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import solc from 'solc';

export const sourcePath = 'contracts/FreelancerEscrow.sol';
export const libraryPath = '@openzeppelin/contracts/utils/ReentrancyGuard.sol';
export function compile(file = sourcePath, helpers = false) {
  const sources = {
    [sourcePath]: { content: fs.readFileSync(file, 'utf8') },
    [libraryPath]: { content: fs.readFileSync('node_modules/' + libraryPath, 'utf8') }
  };
  if (helpers) {
    const helper = 'tests/helpers/TestReceivers.sol';
    sources[helper] = { content: fs.readFileSync(helper, 'utf8') };
  }
  const input = { language: 'Solidity', sources, settings: {
    optimizer: { enabled: true, runs: 200 }, evmVersion: 'shanghai',
    outputSelection: { '*': { '': ['ast'], '*': ['abi', 'metadata', 'evm.bytecode', 'evm.deployedBytecode', 'evm.gasEstimates', 'evm.methodIdentifiers'] } }
  } };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors ?? []).filter(e => e.severity === 'error');
  if (errors.length) throw Error(errors.map(e => e.formattedMessage).join('\n'));
  return { input, output, contract: output.contracts[sourcePath].FreelancerEscrow };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { input, contract } = compile();
  fs.mkdirSync('artifacts', { recursive: true });
  fs.writeFileSync('artifacts/FreelancerEscrow.standard-input.json', JSON.stringify(input, null, 2));
  fs.writeFileSync('artifacts/FreelancerEscrow.json', JSON.stringify(contract, null, 2));
  console.log('FreelancerEscrow', solc.version(), 'shanghai / optimizer 200');
  console.log('Creation bytes', contract.evm.bytecode.object.length / 2, 'runtime bytes', contract.evm.deployedBytecode.object.length / 2);
}
