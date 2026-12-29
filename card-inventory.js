
/* Fruit War Gram - Card Inventory Service v1 */
(function (global) {
  "use strict";

  function validAmount(value) {
    const amount = Number(value);

    return Number.isSafeInteger(amount) && amount > 0
      ? amount
      : 0;
  }

  function create(initialData, catalog) {
    const data =
      initialData &&
      Object.prototype.toString.call(initialData) === "[object Object]"
        ? initialData
        : {};

    function count(key) {
      const value = Number(data[key]);

      return Number.isFinite(value)
        ? Math.max(0, value)
        : 0;
    }

    function canUse(key) {
      return !!(catalog && catalog.getCard(key));
    }

    function add(key, amount) {
      const quantity = validAmount(amount);

      if (!quantity || !canUse(key)) {
        return false;
      }

      data[key] = count(key) + quantity;
      return true;
    }

    function remove(key, amount) {
      const quantity = validAmount(amount);
      const current = count(key);

      if (
        !quantity ||
        !canUse(key) ||
        current < quantity
      ) {
        return false;
      }

      const remaining = current - quantity;

      if (remaining > 0) {
        data[key] = remaining;
      } else {
        delete data[key];
      }

      return true;
    }

    function transfer(
      sourceKey,
      sourceAmount,
      targetKey,
      targetAmount
    ) {
      const input = validAmount(sourceAmount);
      const output = validAmount(targetAmount);

      if (
        !input ||
        !output ||
        sourceKey === targetKey ||
        !canUse(sourceKey) ||
        !canUse(targetKey) ||
        count(sourceKey) < input
      ) {
        return false;
      }

      const remaining = count(sourceKey) - input;

      if (remaining > 0) {
        data[sourceKey] = remaining;
      } else {
        delete data[sourceKey];
      }

      data[targetKey] = count(targetKey) + output;

      return true;
    }

    function total() {
      return Object.keys(data).reduce(function (sum, key) {
        return sum + count(key);
      }, 0);
    }

    function keys(fruitId) {
      return catalog.getAllKeys(fruitId).filter(function (key) {
        return count(key) > 0;
      });
    }

    return Object.freeze({
      data: data,

      count: count,

      has: function (key, amount) {
        return count(key) >= (validAmount(amount) || 1);
      },

      add: add,
      remove: remove,
      transfer: transfer,
      total: total,
      keys: keys,

      snapshot: function () {
        return Object.assign({}, data);
      }
    });
  }
  
  global.FWGCardInventory = Object.freeze({
    create: create
  });

})(window);
