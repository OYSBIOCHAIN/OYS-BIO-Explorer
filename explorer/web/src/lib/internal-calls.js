// A DELEGATECALL or CALLCODE runs the code of another contract inside the caller. The trace of the node gives it the value of the
// call around it, but no coins go to the contract whose code is run.
export const movesCoins = (c) => !/^(DELEGATECALL|CALLCODE)$/i.test(String(c.type || ''));
