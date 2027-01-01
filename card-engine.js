
/* Fruit War Gram - Central Card Catalog v1 */
(function (global) {
  "use strict";

  const RARITIES = Object.freeze([
    "common",
    "rare",
    "epic",
    "legendary",
    "diamond",
    "mythic"
  ]);

  const RARITY_LABELS = Object.freeze([
    "COMMON",
    "RARE",
    "EPIC",
    "LEGENDARY",
    "DIAMOND",
    "MYTHIC"
  ]);

  const FUSION_COSTS = Object.freeze([
    100,
    500,
    1000,
    1500,
    3000,
    5000,
    10000,
    15000,
    20000,
    50000,
    100000,
    200000,
    500000,
    1000000,
    2000000,
    5000000,
    10000000
  ]);

  const fruits = new Map();

  function registerFruit(definition) {
    if (!definition || typeof definition !== "object") {
      throw new TypeError("Fruit definition is required.");
    }

    const id = String(definition.id || "")
      .trim()
      .toLowerCase();

    const name = String(definition.name || "").trim();

    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !name) {
      throw new Error("Fruit id and name are invalid.");
    }

    if (fruits.has(id)) {
      throw new Error("Fruit is already registered: " + id);
    }

    const sourceStats = definition.stats || {};
    const availableStars = {};
    const stats = {};

    RARITIES.forEach(function (rarity) {
      const levels = sourceStats[rarity];

      if (!Array.isArray(levels) || levels.length !== 3) {
        throw new Error(
          "Each rarity needs exactly three stat levels: " + rarity
        );
      }

      const configuredStars = definition.availableStars &&
        definition.availableStars[rarity];
      availableStars[rarity] = Object.freeze(
        Array.isArray(configuredStars) ? configuredStars.slice() : [1, 2, 3]
      );
      if (
        !availableStars[rarity].length ||
        availableStars[rarity].some(function (star) {
          return !Number.isInteger(star) || star < 1 || star > 3;
        })
      ) {
        throw new Error("Invalid available star levels for " + id + " " + rarity);
      }

      stats[rarity] = Object.freeze(
        levels.map(function (entry, index) {
          const damage = Number(entry && entry.damage);
          const hp = Number(entry && entry.hp);

          if (
            !Number.isSafeInteger(damage) ||
            damage <= 0 ||
            !Number.isSafeInteger(hp) ||
            hp <= 0
          ) {
            throw new Error(
              "Invalid " +
              id +
              " " +
              rarity +
              " " +
              (index + 1) +
              " stats."
            );
          }

          return Object.freeze({
            damage: damage,
            hp: hp
          });
        })
      );
    });

    const fruit = Object.freeze({
      id: id,
      name: name,
      stats: Object.freeze(stats),
      availableStars: Object.freeze(availableStars),
      imageExtension: definition.imageExtension === ".png" ? ".png" : ".jpg"
    });

    fruits.set(id, fruit);

    return {
      id: fruit.id,
      name: fruit.name
    };
  }

  function getFruit(id) {
    const fruit = fruits.get(
      String(id || "").toLowerCase()
    );

    return fruit
      ? {
          id: fruit.id,
          name: fruit.name
        }
      : null;
  }

  function getFruits() {
    return Array.from(fruits.values()).map(function (fruit) {
      return {
        id: fruit.id,
        name: fruit.name
      };
    });
  }

  function parseKey(key) {
    const match =
      /^([a-z0-9]+(?:-[a-z0-9]+)*)-(common|rare|epic|legendary|diamond|mythic)-([1-3])$/
        .exec(String(key || ""));

    if (!match || !fruits.has(match[1])) {
      return null;
    }

    return {
      fruit: match[1],
      rarity: match[2],
      stars: Number(match[3]),
      key: String(key)
    };
  }

  function makeKey(fruitId, rarity, stars) {
    const fruit = String(fruitId || "carrot").toLowerCase();
    const level = Number(stars);

    if (
      !fruits.has(fruit) ||
      RARITIES.indexOf(rarity) < 0 ||
      !Number.isInteger(level) ||
      level < 1 ||
      level > 3 ||
      fruits.get(fruit).availableStars[rarity].indexOf(level) < 0
    ) {
      return null;
    }

    return fruit + "-" + rarity + "-" + level;
  }

  function getCard(key) {
    const parsed = parseKey(key);

    if (!parsed) {
      return null;
    }

    const fruit = fruits.get(parsed.fruit);
    if (fruit.availableStars[parsed.rarity].indexOf(parsed.stars) < 0) {
      return null;
    }

    const stats =
      fruit.stats[parsed.rarity][parsed.stars - 1];

    return {
      key: parsed.key,
      fruit: fruit.id,
      fruitName: fruit.name,
      rarity: parsed.rarity,
      stars: parsed.stars,
      damage: stats.damage,
      hp: stats.hp,
      image:
        parsed.fruit +
        "-" +
        parsed.rarity +
        "-" +
        parsed.stars +
        fruit.imageExtension
    };
  }

  function getAllKeys(fruitId) {
    const ids = fruitId
      ? [String(fruitId).toLowerCase()]
      : Array.from(fruits.keys());

    const keys = [];

    ids.forEach(function (id) {
      if (!fruits.has(id)) {
        return;
      }

      RARITIES.forEach(function (rarity) {
        [1, 2, 3].forEach(function (stars) {
          const key = makeKey(id, rarity, stars);
          if (key) keys.push(key);
        });
      });
    });

    return keys;
  }

  function getAllImageFiles() {
    return getAllKeys().map(function (key) {
      return getCard(key).image;
    });
  }

  function getStats(key) {
    const card = getCard(key);

    return card
      ? {
          damage: card.damage,
          hp: card.hp
        }
      : null;
  }

  function getNextFusion(key) {
    const card = getCard(key);

    if (!card) {
      return null;
    }

    const index =
      RARITIES.indexOf(card.rarity) * 3 +
      card.stars -
      1;

    if (index >= 17) {
      return null;
    }

    const nextIndex = index + 1;

    const nextRarity =
      RARITIES[Math.floor(nextIndex / 3)];

    const nextStars =
      (nextIndex % 3) + 1;

    const nextKey = makeKey(
      card.fruit,
      nextRarity,
      nextStars
    );

    const result = getCard(nextKey);

    return result
      ? Object.assign(result, {
          cost: FUSION_COSTS[index]
        })
      : null;
  }

  function title(card) {
    if (!card) {
      return "Unknown Card";
    }

    const rarity =
      card.rarity.charAt(0).toUpperCase() +
      card.rarity.slice(1);

    return rarity + " " + card.fruitName;
  }

  // Existing Carrot card data
  registerFruit({
    id: "carrot",
    name: "Carrot",

    stats: {
      common: [
        { damage: 5, hp: 10 },
        { damage: 7, hp: 14 },
        { damage: 9, hp: 21 }
      ],

      rare: [
        { damage: 12, hp: 30 },
        { damage: 17, hp: 43 },
        { damage: 29, hp: 68 }
      ],

      epic: [
        { damage: 33, hp: 88 },
        { damage: 38, hp: 94 },
        { damage: 55, hp: 110 }
      ],

      legendary: [
        { damage: 77, hp: 140 },
        { damage: 88, hp: 178 },
        { damage: 99, hp: 200 }
      ],

      diamond: [
        { damage: 110, hp: 300 },
        { damage: 132, hp: 400 },
        { damage: 175, hp: 500 }
      ],

      mythic: [
        { damage: 220, hp: 550 },
        { damage: 275, hp: 700 },
        { damage: 500, hp: 1500 }
      ]
    }
  });

    // Tomato card data
  registerFruit({
    id: "tomato",
    name: "Tomato",

    stats: {
      common: [
        { damage: 5, hp: 10 },
        { damage: 7, hp: 14 },
        { damage: 9, hp: 21 }
      ],

      rare: [
        { damage: 12, hp: 30 },
        { damage: 17, hp: 43 },
        { damage: 29, hp: 68 }
      ],

      epic: [
        { damage: 33, hp: 88 },
        { damage: 38, hp: 94 },
        { damage: 55, hp: 110 }
      ],

      legendary: [
        { damage: 77, hp: 140 },
        { damage: 88, hp: 178 },
        { damage: 99, hp: 200 }
      ],

      diamond: [
        { damage: 110, hp: 300 },
        { damage: 132, hp: 400 },
        { damage: 175, hp: 500 }
      ],

      mythic: [
        { damage: 220, hp: 550 },
        { damage: 275, hp: 700 },
        { damage: 500, hp: 1500 }
      ]
    }
  });
  
  // Watermelon card data
  registerFruit({
    id: "watermelon",
    name: "Watermelon",

    stats: {
      common: [
        { damage: 5, hp: 10 },
        { damage: 7, hp: 14 },
        { damage: 9, hp: 21 }
      ],

      rare: [
        { damage: 12, hp: 30 },
        { damage: 17, hp: 43 },
        { damage: 29, hp: 68 }
      ],

      epic: [
        { damage: 33, hp: 88 },
        { damage: 38, hp: 94 },
        { damage: 55, hp: 110 }
      ],

      legendary: [
        { damage: 77, hp: 140 },
        { damage: 88, hp: 178 },
        { damage: 99, hp: 200 }
      ],

      diamond: [
        { damage: 110, hp: 300 },
        { damage: 132, hp: 400 },
        { damage: 175, hp: 500 }
      ],

      mythic: [
        { damage: 250, hp: 600 },
        { damage: 290, hp: 900 },
        { damage: 650, hp: 1800 }
      ]
    }
  });

  // Cucumber Ninja card data
  registerFruit({
    id: "cucumber",
    name: "Cucumber Ninja",

    stats: {
      common: [
        { damage: 5, hp: 10 },
        { damage: 7, hp: 14 },
        { damage: 9, hp: 21 }
      ],

      rare: [
        { damage: 12, hp: 30 },
        { damage: 17, hp: 43 },
        { damage: 23, hp: 40 }
      ],

      epic: [
        { damage: 27, hp: 65 },
        { damage: 32, hp: 79 },
        { damage: 39, hp: 91 }
      ],

      legendary: [
        { damage: 50, hp: 100 },
        { damage: 60, hp: 130 },
        { damage: 70, hp: 150 }
      ],

      diamond: [
        { damage: 110, hp: 300 },
        { damage: 132, hp: 400 },
        { damage: 175, hp: 500 }
      ],

      mythic: [
        { damage: 130, hp: 380 },
        { damage: 180, hp: 450 },
        { damage: 250, hp: 790 }
      ]
    }
  });

  // Kiwi card data (17 available variants; Mythic 3 will be added later)
  registerFruit({
    id: "kiwi",
    name: "Kiwi",
    imageExtension: ".png",
    availableStars: {
      mythic: [1, 2]
    },
    stats: {
      common: [
        { damage: 5, hp: 10 },
        { damage: 7, hp: 14 },
        { damage: 9, hp: 21 }
      ],
      rare: [
        { damage: 12, hp: 30 },
        { damage: 17, hp: 43 },
        { damage: 29, hp: 68 }
      ],
      epic: [
        { damage: 33, hp: 88 },
        { damage: 38, hp: 94 },
        { damage: 55, hp: 110 }
      ],
      legendary: [
        { damage: 77, hp: 140 },
        { damage: 88, hp: 178 },
        { damage: 99, hp: 200 }
      ],
      diamond: [
        { damage: 110, hp: 300 },
        { damage: 132, hp: 400 },
        { damage: 175, hp: 500 }
      ],
      mythic: [
        { damage: 220, hp: 550 },
        { damage: 275, hp: 700 },
        { damage: 500, hp: 1500 }
      ]
    }
  });

  global.FWGCardEngine = Object.freeze({
    version: 1,

    rarityNames: RARITIES,
    rarityLabels: RARITY_LABELS,
    fusionCosts: FUSION_COSTS,

    registerFruit: registerFruit,
    getFruit: getFruit,
    getFruits: getFruits,

    makeKey: makeKey,
    getCard: getCard,
    getAllKeys: getAllKeys,
    getAllImageFiles: getAllImageFiles,

    getStats: getStats,
    getNextFusion: getNextFusion,
    title: title
  });

})(window);
