/**
 * Cross-browser ES2024–ES2026 runtime polyfills required by pdfjs-dist v6+
 * on iOS Safari / WebKit and older mobile browsers.
 *
 * Exports BOTH:
 * - installBrowserPolyfills(): runs on the main thread
 * - BROWSER_POLYFILL_JS: self-contained JS snippet injected into the PDF.js Web Worker
 *   so Worker-thread calls (Map.prototype.getOrInsertComputed, Math.sumPrecise,
 *   Uint8Array.prototype.toHex / fromBase64, Promise.withResolvers, Promise.try, etc.)
 *   never throw on iOS/WebKit.
 */

export const BROWSER_POLYFILL_JS = `(function(g){
  'use strict';
  if(!g) return;
  function def(obj,key,val){
    if(obj && typeof obj[key] !== 'function'){
      try{ Object.defineProperty(obj,key,{value:val,writable:true,configurable:true}); }
      catch(_){ obj[key]=val; }
    }
  }
  if(typeof g.Map==='function' && g.Map.prototype){
    def(g.Map.prototype,'getOrInsert',function(k,v){
      if(this.has(k)) return this.get(k);
      this.set(k,v);
      return v;
    });
    def(g.Map.prototype,'getOrInsertComputed',function(k,cb){
      if(typeof cb!=='function') throw new TypeError('callbackfn is not a function');
      if(this.has(k)) return this.get(k);
      var v=cb(k);
      this.set(k,v);
      return v;
    });
  }
  if(typeof g.WeakMap==='function' && g.WeakMap.prototype){
    def(g.WeakMap.prototype,'getOrInsert',function(k,v){
      if(this.has(k)) return this.get(k);
      this.set(k,v);
      return v;
    });
    def(g.WeakMap.prototype,'getOrInsertComputed',function(k,cb){
      if(typeof cb!=='function') throw new TypeError('callbackfn is not a function');
      if(this.has(k)) return this.get(k);
      var v=cb(k);
      this.set(k,v);
      return v;
    });
  }
  if(typeof g.Promise==='function'){
    def(g.Promise,'withResolvers',function(){
      var resolve,reject;
      var promise=new this(function(res,rej){ resolve=res; reject=rej; });
      return {promise:promise,resolve:resolve,reject:reject};
    });
    def(g.Promise,'try',function(fn){
      var args=Array.prototype.slice.call(arguments,1);
      return new this(function(resolve){ resolve(fn.apply(undefined,args)); });
    });
  }
  if(typeof g.Math==='object'){
    def(g.Math,'sumPrecise',function(items){
      if(items==null) throw new TypeError('items is not iterable');
      var sum=0,c=0,count=0,posInf=false,negInf=false,hasNaN=false,hasPosZero=false;
      for(var x of items){
        if(typeof x!=='number') throw new TypeError('sumPrecise requires numbers');
        count++;
        if(Number.isNaN(x)){ hasNaN=true; continue; }
        if(x===Infinity){ posInf=true; continue; }
        if(x===-Infinity){ negInf=true; continue; }
        if(x===0 && (1/x)>0) hasPosZero=true;
        var t=sum+x;
        if(Math.abs(sum)>=Math.abs(x)) c+=(sum-t)+x;
        else c+=(x-t)+sum;
        sum=t;
      }
      if(hasNaN || (posInf && negInf)) return NaN;
      if(posInf) return Infinity;
      if(negInf) return -Infinity;
      if(count===0) return -0;
      var out=sum+c;
      if(out===0) return hasPosZero ? 0 : -0;
      return out;
    });
  }
  if(typeof g.Uint8Array==='function' && g.Uint8Array.prototype){
    var HEX='0123456789abcdef';
    def(g.Uint8Array.prototype,'toHex',function(){
      var out='';
      for(var i=0;i<this.length;i++){
        var b=this[i];
        out+=HEX[b>>4]+HEX[b&15];
      }
      return out;
    });
    def(g.Uint8Array,'fromHex',function(str){
      if(typeof str!=='string' || str.length%2!==0) throw new SyntaxError('Invalid hex string');
      var arr=new Uint8Array(str.length/2);
      for(var i=0;i<arr.length;i++){
        var v=parseInt(str.slice(i*2,i*2+2),16);
        if(Number.isNaN(v)) throw new SyntaxError('Invalid hex character');
        arr[i]=v;
      }
      return arr;
    });
    def(g.Uint8Array.prototype,'setFromHex',function(str){
      var parsed=g.Uint8Array.fromHex(str);
      var n=Math.min(this.length,parsed.length);
      this.set(parsed.subarray(0,n));
      return {read:n*2,written:n};
    });
    def(g.Uint8Array.prototype,'toBase64',function(opts){
      var bin='';
      var chunk=8192;
      for(var i=0;i<this.length;i+=chunk){
        bin+=String.fromCharCode.apply(null,Array.prototype.slice.call(this.subarray(i,i+chunk)));
      }
      var b64=g.btoa(bin);
      if(opts && opts.alphabet==='base64url'){
        b64=b64.replace(/\\+/g,'-').replace(/\\//g,'_');
      }
      if(opts && opts.omitPadding){
        b64=b64.replace(/=+$/,'');
      }
      return b64;
    });
    def(g.Uint8Array,'fromBase64',function(str,opts){
      if(typeof str!=='string') throw new TypeError('Invalid base64 string');
      var s=str.replace(/[\\t\\n\\f\\r ]+/g,'');
      if(opts && opts.alphabet==='base64url'){
        s=s.replace(/-/g,'+').replace(/_/g,'/');
      }
      while(s.length%4!==0) s+='=';
      var bin=g.atob(s);
      var out=new Uint8Array(bin.length);
      for(var i=0;i<bin.length;i++) out[i]=bin.charCodeAt(i);
      return out;
    });
    def(g.Uint8Array.prototype,'setFromBase64',function(str,opts){
      var parsed=g.Uint8Array.fromBase64(str,opts);
      var n=Math.min(this.length,parsed.length);
      this.set(parsed.subarray(0,n));
      return {read:str.length,written:n};
    });
  }
  if(typeof g.Array==='function' && g.Array.prototype){
    def(g.Array.prototype,'findLast',function(pred,thisArg){
      for(var i=this.length-1;i>=0;i--){
        if(pred.call(thisArg,this[i],i,this)) return this[i];
      }
      return undefined;
    });
    def(g.Array.prototype,'findLastIndex',function(pred,thisArg){
      for(var i=this.length-1;i>=0;i--){
        if(pred.call(thisArg,this[i],i,this)) return i;
      }
      return -1;
    });
    def(g.Array.prototype,'toReversed',function(){ return this.slice().reverse(); });
    def(g.Array.prototype,'toSorted',function(cmp){ return this.slice().sort(cmp); });
    def(g.Array.prototype,'toSpliced',function(start,del){
      var copy=this.slice();
      var items=Array.prototype.slice.call(arguments,2);
      copy.splice.apply(copy,[start,del].concat(items));
      return copy;
    });
    def(g.Array.prototype,'with',function(idx,val){
      var copy=this.slice();
      var k=idx<0?copy.length+idx:idx;
      if(k<0||k>=copy.length) throw new RangeError('Invalid index');
      copy[k]=val;
      return copy;
    });
  }
  if(typeof g.Object==='function'){
    def(g.Object,'groupBy',function(items,cb){
      var obj=Object.create(null);
      var i=0;
      for(var item of items){
        var k=cb(item,i++);
        if(!obj[k]) obj[k]=[];
        obj[k].push(item);
      }
      return obj;
    });
  }
  if(typeof g.Map==='function'){
    def(g.Map,'groupBy',function(items,cb){
      var map=new g.Map();
      var i=0;
      for(var item of items){
        var k=cb(item,i++);
        var list=map.get(k);
        if(!list){ list=[]; map.set(k,list); }
        list.push(item);
      }
      return map;
    });
  }
  if(typeof g.RegExp==='function'){
    def(g.RegExp,'escape',function(str){
      return String(str).replace(/[\\\\^$.*+?()[\\]{}|/]/g,'\\\\$&');
    });
  }
})(typeof globalThis!=='undefined'?globalThis:typeof self!=='undefined'?self:window);`;

let installed = false;

export function installBrowserPolyfills(): void {
  if (installed) return;
  installed = true;
  const g: Record<string, unknown> =
    typeof globalThis !== 'undefined'
      ? (globalThis as unknown as Record<string, unknown>)
      : typeof self !== 'undefined'
      ? (self as unknown as Record<string, unknown>)
      : (window as unknown as Record<string, unknown>);

  const def = (obj: object | undefined, key: string, val: unknown) => {
    if (!obj || typeof (obj as Record<string, unknown>)[key] === 'function') return;
    try {
      Object.defineProperty(obj, key, { value: val, writable: true, configurable: true });
    } catch {
      (obj as Record<string, unknown>)[key] = val;
    }
  };

  if (typeof Map === 'function') {
    def(Map.prototype, 'getOrInsert', function <K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
      if (this.has(key)) return this.get(key) as V;
      this.set(key, defaultValue);
      return defaultValue;
    });
    def(
      Map.prototype,
      'getOrInsertComputed',
      function <K, V>(this: Map<K, V>, key: K, callbackfn: (k: K) => V): V {
        if (typeof callbackfn !== 'function') {
          throw new TypeError('callbackfn is not a function');
        }
        if (this.has(key)) return this.get(key) as V;
        const value = callbackfn(key);
        this.set(key, value);
        return value;
      }
    );
  }

  if (typeof WeakMap === 'function') {
    def(
      WeakMap.prototype,
      'getOrInsert',
      function <K extends WeakKey, V>(this: WeakMap<K, V>, key: K, defaultValue: V): V {
        if (this.has(key)) return this.get(key) as V;
        this.set(key, defaultValue);
        return defaultValue;
      }
    );
    def(
      WeakMap.prototype,
      'getOrInsertComputed',
      function <K extends WeakKey, V>(this: WeakMap<K, V>, key: K, callbackfn: (k: K) => V): V {
        if (typeof callbackfn !== 'function') {
          throw new TypeError('callbackfn is not a function');
        }
        if (this.has(key)) return this.get(key) as V;
        const value = callbackfn(key);
        this.set(key, value);
        return value;
      }
    );
  }

  if (typeof Promise === 'function') {
    def(Promise, 'withResolvers', function <T>(this: PromiseConstructor) {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new this<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    });
    def(
      Promise,
      'try',
      function <T, A extends unknown[]>(
        this: PromiseConstructor,
        fn: (...args: A) => T | PromiseLike<T>,
        ...args: A
      ) {
        return new this<T>((resolve) => {
          resolve(fn(...args));
        });
      }
    );
  }

  if (typeof Math === 'object') {
    def(Math, 'sumPrecise', function (items: Iterable<number>): number {
      if (items == null) throw new TypeError('items is not iterable');
      let sum = 0;
      let c = 0;
      let count = 0;
      let posInf = false;
      let negInf = false;
      let hasNaN = false;
      let hasPosZero = false;
      for (const x of items) {
        if (typeof x !== 'number') throw new TypeError('sumPrecise requires numbers');
        count++;
        if (Number.isNaN(x)) {
          hasNaN = true;
          continue;
        }
        if (x === Infinity) {
          posInf = true;
          continue;
        }
        if (x === -Infinity) {
          negInf = true;
          continue;
        }
        if (x === 0 && 1 / x > 0) hasPosZero = true;
        const t = sum + x;
        if (Math.abs(sum) >= Math.abs(x)) c += sum - t + x;
        else c += x - t + sum;
        sum = t;
      }
      if (hasNaN || (posInf && negInf)) return NaN;
      if (posInf) return Infinity;
      if (negInf) return -Infinity;
      if (count === 0) return -0;
      const out = sum + c;
      if (out === 0) return hasPosZero ? 0 : -0;
      return out;
    });
  }

  if (typeof Uint8Array === 'function') {
    const HEX = '0123456789abcdef';
    def(Uint8Array.prototype, 'toHex', function (this: Uint8Array): string {
      let out = '';
      for (let i = 0; i < this.length; i++) {
        const b = this[i];
        out += HEX[b >> 4] + HEX[b & 15];
      }
      return out;
    });
    def(Uint8Array, 'fromHex', function (str: string): Uint8Array {
      if (typeof str !== 'string' || str.length % 2 !== 0) {
        throw new SyntaxError('Invalid hex string');
      }
      const arr = new Uint8Array(str.length / 2);
      for (let i = 0; i < arr.length; i++) {
        const v = parseInt(str.slice(i * 2, i * 2 + 2), 16);
        if (Number.isNaN(v)) throw new SyntaxError('Invalid hex character');
        arr[i] = v;
      }
      return arr;
    });
    def(
      Uint8Array.prototype,
      'setFromHex',
      function (this: Uint8Array, str: string): { read: number; written: number } {
        const parsed = (
          Uint8Array as unknown as { fromHex: (s: string) => Uint8Array }
        ).fromHex(str);
        const n = Math.min(this.length, parsed.length);
        this.set(parsed.subarray(0, n));
        return { read: n * 2, written: n };
      }
    );
    def(
      Uint8Array.prototype,
      'toBase64',
      function (
        this: Uint8Array,
        opts?: { alphabet?: 'base64' | 'base64url'; omitPadding?: boolean }
      ): string {
        let bin = '';
        const chunk = 8192;
        for (let i = 0; i < this.length; i += chunk) {
          bin += String.fromCharCode(...this.subarray(i, i + chunk));
        }
        let b64 = btoa(bin);
        if (opts?.alphabet === 'base64url') {
          b64 = b64.replace(/\+/g, '-').replace(/\//g, '_');
        }
        if (opts?.omitPadding) {
          b64 = b64.replace(/=+$/, '');
        }
        return b64;
      }
    );
    def(
      Uint8Array,
      'fromBase64',
      function (
        str: string,
        opts?: { alphabet?: 'base64' | 'base64url' }
      ): Uint8Array {
        if (typeof str !== 'string') throw new TypeError('Invalid base64 string');
        let s = str.replace(/[\t\n\f\r ]+/g, '');
        if (opts?.alphabet === 'base64url') {
          s = s.replace(/-/g, '+').replace(/_/g, '/');
        }
        while (s.length % 4 !== 0) s += '=';
        const bin = atob(s);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
    );
    def(
      Uint8Array.prototype,
      'setFromBase64',
      function (
        this: Uint8Array,
        str: string,
        opts?: { alphabet?: 'base64' | 'base64url' }
      ): { read: number; written: number } {
        const parsed = (
          Uint8Array as unknown as {
            fromBase64: (s: string, o?: { alphabet?: 'base64' | 'base64url' }) => Uint8Array;
          }
        ).fromBase64(str, opts);
        const n = Math.min(this.length, parsed.length);
        this.set(parsed.subarray(0, n));
        return { read: str.length, written: n };
      }
    );
  }

  if (typeof Array === 'function') {
    def(Array.prototype, 'findLast', function <T>(
      this: T[],
      pred: (v: T, i: number, a: T[]) => boolean,
      thisArg?: unknown
    ): T | undefined {
      for (let i = this.length - 1; i >= 0; i--) {
        if (pred.call(thisArg, this[i], i, this)) return this[i];
      }
      return undefined;
    });
    def(Array.prototype, 'findLastIndex', function <T>(
      this: T[],
      pred: (v: T, i: number, a: T[]) => boolean,
      thisArg?: unknown
    ): number {
      for (let i = this.length - 1; i >= 0; i--) {
        if (pred.call(thisArg, this[i], i, this)) return i;
      }
      return -1;
    });
    def(Array.prototype, 'toReversed', function <T>(this: T[]): T[] {
      return this.slice().reverse();
    });
    def(Array.prototype, 'toSorted', function <T>(this: T[], cmp?: (a: T, b: T) => number): T[] {
      return this.slice().sort(cmp);
    });
    def(
      Array.prototype,
      'toSpliced',
      function <T>(this: T[], start: number, deleteCount?: number, ...items: T[]): T[] {
        const copy = this.slice();
        if (deleteCount === undefined) copy.splice(start);
        else copy.splice(start, deleteCount, ...items);
        return copy;
      }
    );
    def(Array.prototype, 'with', function <T>(this: T[], idx: number, val: T): T[] {
      const copy = this.slice();
      const k = idx < 0 ? copy.length + idx : idx;
      if (k < 0 || k >= copy.length) throw new RangeError('Invalid index');
      copy[k] = val;
      return copy;
    });
  }

  if (typeof Object === 'function') {
    def(Object, 'groupBy', function <T, K extends PropertyKey>(
      items: Iterable<T>,
      cb: (item: T, index: number) => K
    ) {
      const obj = Object.create(null) as Record<K, T[]>;
      let i = 0;
      for (const item of items) {
        const k = cb(item, i++);
        if (!obj[k]) obj[k] = [];
        obj[k].push(item);
      }
      return obj;
    });
  }

  if (typeof Map === 'function') {
    def(Map, 'groupBy', function <T, K>(items: Iterable<T>, cb: (item: T, index: number) => K) {
      const map = new Map<K, T[]>();
      let i = 0;
      for (const item of items) {
        const k = cb(item, i++);
        let list = map.get(k);
        if (!list) {
          list = [];
          map.set(k, list);
        }
        list.push(item);
      }
      return map;
    });
  }

  if (typeof RegExp === 'function') {
    def(RegExp, 'escape', function (str: string): string {
      return String(str).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    });
  }

  void g;
}

installBrowserPolyfills();
