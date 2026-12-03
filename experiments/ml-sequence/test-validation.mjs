import assert from 'node:assert/strict';
import {validatePath,validateModelSvg} from './validate-output.mjs';
for(const good of ['M12 10L20 15Z','M1-2.5C0 1 2 3 4 5','M0 0a2 2 0 0 1 4 4'])assert.doesNotThrow(()=>validatePath(good));
for(const bad of ['M12 10 12v10','M0','L1 2','M0 0L1','M0 0 X2 3','M0 0A1 1 0 2 0 2 2','M0 0A1 1 0 0.0 1.0 2 2','M0,,0'])assert.throws(()=>validatePath(bad));
assert.doesNotThrow(()=>validateModelSvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L2 3"/></svg>'));
for(const bad of ['<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1"/></svg>','<svg xmlns="http://www.w3.org/2000/svg"><circle r="abc"/></svg>','<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'])assert.throws(()=>validateModelSvg(bad));
console.log('Strict model geometry and SVG validation passed.');
