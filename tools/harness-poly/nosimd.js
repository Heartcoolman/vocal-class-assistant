'use strict';
if (location.search.indexOf('nosimd') >= 0) WebAssembly.validate = () => false;
