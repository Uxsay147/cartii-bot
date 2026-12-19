// index.js - Bot Discord (discord.js v14)
// Installation : npm install discord.js
// Lancement    : node index.js

const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  SlashCommandBuilder,
  MessageFlags,
} = require('discord.js');

const setupServer = require('./setupServer'); // 👈 module /setup-serveur
const moderation = require('./moderation'); // 👈 module modération / anti-spam

const TOKEN = process.env.TOKEN; // Token mis dans les variables d'environnement de Render
const PREFIX = '!';

// Le bot ne répond que dans les salons dont le nom commence par ça
// (ex: ticket-0001, ticket-pseudo). Mets TICKET_ONLY = false pour répondre partout.
// (Ne concerne pas le jeu du nombre mystère, qui marche dans n'importe quel salon.)
const TICKET_ONLY = true;
const TICKET_PREFIX = 'ticket';

// GIF affiché en bas de l'embed
const GIF_URL =
  'https://cdn.discordapp.com/attachments/1566705722257842266/1566705905355984896/dxt-logo-mauve-fluo.gif?ex=6af36753&is=6af215d3&hm=ae08e318ec5c2dbf062ed965139baded7983577e172ba2b702f304847488f233&';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // À activer aussi dans le Developer Portal
    GatewayIntentBits.GuildMembers, // 👈 À activer aussi dans le Developer Portal (Server Members Intent)
  ],
});

moderation.init(client); // 👈 active l'anti-spam, l'anti-raid, les logs, etc.

const prices = [
  { name: 'Citizen', price: '10$' },
  { name: 'Pistol Soundpack', price: '10$' },
  { name: 'Soundpack with Auto', price: '20$' },
  { name: 'Pistol Replace', price: '10$' },
  { name: 'Reshade', price: '5$' },
  { name: 'Clothes', price: '8$ piece' },
];

// --- Payment methods ---
// Pour avoir les vrais logos : ajoute les emojis PayPal et Interac à ton serveur Discord,
// écris \:nomdelemoji: dans un salon pour récupérer son code (ex: <:paypal:123456789>),
// puis colle-le à la place des emojis ci-dessous.
const PAYPAL_EMOJI = '🅿️'; // remplace par <:paypal:ID>
const INTERAC_EMOJI = '💳'; // remplace par <:interac:ID>
const PAYPAL_EMAIL = 'dxtcustom@outlook.com';
const INTERAC_EMAIL = 'dxtcustom@outlook.com';

// --- Vouch ---
// Salon trouvé par son nom : 【✅】𝙫𝙤𝙪𝙘𝙝
// Les caractères stylisés sont convertis en lettres normales pour la comparaison.
// (Le salon "✅・vouch" créé par /setup-serveur est aussi retrouvé grâce au mot "vouch".)
const VOUCH_CHANNEL_NAME = '【✅】𝙫𝙤𝙪𝙘𝙝';

const normalize = (str) => str.normalize('NFKC').toLowerCase();

async function findVouchChannel(guild) {
  const channels = await guild.channels.fetch();
  return (
    channels.find((c) => c && c.isTextBased() && c.name === VOUCH_CHANNEL_NAME) ||
    channels.find((c) => c && c.isTextBased() && normalize(c.name).includes('vouch'))
  );
}

// Calcule le prochain numéro d'avis en lisant les derniers avis du salon
// (pas de fichier, donc ça survit aux redémarrages de Render)
async function getNextVouchNumber(channel) {
  const msgs = await channel.messages.fetch({ limit: 50 });
  let max = 0;
  for (const m of msgs.values()) {
    const match = m.embeds[0]?.title?.match(/^Avis nº(\d+)/);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return max + 1;
}

// --- Nombre mystère ---
const MYSTERE_MIN = 1;
const MYSTERE_MAX = 1000;
const MYSTERE_COOLDOWN = 15 * 1000; // 1 tentative toutes les 15 secondes

// channelId -> { number, reward, lastTry: Map<userId, timestamp> }
// (en mémoire : une partie en cours est perdue si Render redémarre le bot)
const mysteryGames = new Map();

// --- Qui peut lancer / arrêter le jeu ---
// Mets ici les IDs des personnes autorisées (entre guillemets, séparés par des virgules).
// Pour copier un ID : Paramètres Discord > Avancés > active le "Mode développeur",
// puis clic droit sur la personne (ou le rôle) > "Copier l'identifiant".
// Le propriétaire du serveur a toujours le droit.
const ALLOWED_USER_IDS = [
  '757391603475152967',
  '993376344345956442',
  '690168116042268728',
];
const ALLOWED_ROLE_IDS = [
  // '111111111111111111', // ex : rôle Staff
];

function canUseMystere(interaction) {
  if (interaction.guild.ownerId === interaction.user.id) return true;
  if (ALLOWED_USER_IDS.includes(interaction.user.id)) return true;

  const roles = interaction.member?.roles;
  const roleIds = Array.isArray(roles) ? roles : [...(roles?.cache?.keys() ?? [])];
  return roleIds.some((id) => ALLOWED_ROLE_IDS.includes(id));
}

// Commandes slash (l'accès est contrôlé par la liste ci-dessous)
const slashCommands = [
  new SlashCommandBuilder()
    .setName('chiffremystere')
    .setDescription(`Lance le nombre mystère (entre ${MYSTERE_MIN} et ${MYSTERE_MAX})`)
    .addIntegerOption((opt) =>
      opt
        .setName('nombre')
        .setDescription(`Le nombre à trouver (entre ${MYSTERE_MIN} et ${MYSTERE_MAX})`)
        .setMinValue(MYSTERE_MIN)
        .setMaxValue(MYSTERE_MAX)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('recompense')
        .setDescription('Ce que le gagnant remporte (ex : Nitro, Soundpack...)')
        .setMaxLength(100)
        .setRequired(true)
    )
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('chiffremystere-stop')
    .setDescription('Arrête la partie de nombre mystère en cours dans ce salon')
    .setDMPermission(false),
  setupServer.data.setDMPermission(false), // 👈 commande /setup-serveur
  ...moderation.commands, // 👈 /warn /mute /kick /ban /clear /lock etc.
].map((c) => c.toJSON());

async function registerCommands(guild) {
  await guild.commands.set(slashCommands).catch((err) => {
    console.error(`Impossible d'enregistrer les commandes sur ${guild.name}`, err);
  });
}

client.once('clientReady', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Enregistrement par serveur : les commandes apparaissent tout de suite
  for (const guild of client.guilds.cache.values()) {
    await registerCommands(guild);
  }
});

client.on('guildCreate', (guild) => registerCommands(guild));

// ---------- /chiffremystere <recompense>, /chiffremystere-stop et /setup-serveur ----------
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.guild) return;

  // 👇 commandes de modération (/warn, /mute, /kick, /ban, /clear, /lock...)
  if (await moderation.handleInteraction(interaction)) return;

  // 👇 /setup-serveur (les vérifications de permission sont dans setupServer.js)
  if (interaction.commandName === 'setup-serveur') {
    return setupServer.execute(interaction);
  }

  if (
    (interaction.commandName === 'chiffremystere' ||
      interaction.commandName === 'chiffremystere-stop') &&
    !canUseMystere(interaction)
  ) {
    return interaction.reply({
      content: "❌ Tu n'as pas la permission d'utiliser cette commande.",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (interaction.commandName === 'chiffremystere') {
    if (mysteryGames.has(interaction.channelId)) {
      return interaction.reply({
        content: '❌ Une partie est déjà en cours dans ce salon !',
        flags: MessageFlags.Ephemeral,
      });
    }

    const number = interaction.options.getInteger('nombre', true);
    const reward = interaction.options.getString('recompense', true);

    mysteryGames.set(interaction.channelId, {
      number,
      reward,
      lastTry: new Map(),
    });

    const embed = new EmbedBuilder()
      .setTitle('🎯 LE NOMBRE MYSTÈRE')
      .setColor(0x5865f2)
      .setDescription(
        `🔢 Trouvez le nombre entre **${MYSTERE_MIN}** et **${MYSTERE_MAX}** !\n` +
          `⏱️ Une tentative toutes les **${MYSTERE_COOLDOWN / 1000} secondes** !\n` +
          `🎁 Récompense : **${reward}**\n` +
          '🏆 Le premier à trouver gagne !\n\n' +
          'Écris un nombre dans ce salon :\n' +
          "🔼 c'est plus • 🔽 c'est moins • ⏳ trop tôt = message supprimé"
      );

    return interaction.reply({ embeds: [embed] });
  }

  if (interaction.commandName === 'chiffremystere-stop') {
    if (!mysteryGames.delete(interaction.channelId)) {
      return interaction.reply({
        content: '❌ Aucune partie en cours dans ce salon.',
        flags: MessageFlags.Ephemeral,
      });
    }
    return interaction.reply('🛑 Partie arrêtée.');
  }
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.guild) return;

  // ---------- Tentatives du nombre mystère (simples nombres, sans préfixe) ----------
  const game = mysteryGames.get(message.channel.id);
  if (game && /^\d+$/.test(message.content.trim())) {
    const guess = parseInt(message.content.trim(), 10);
    if (guess < MYSTERE_MIN || guess > MYSTERE_MAX) return;

    // Trop tôt : le message est supprimé
    const now = Date.now();
    const last = game.lastTry.get(message.author.id) || 0;
    if (now - last < MYSTERE_COOLDOWN) {
      message.delete().catch(() => {});
      return;
    }
    game.lastTry.set(message.author.id, now);

    if (guess === game.number) {
      mysteryGames.delete(message.channel.id);
      await message.react('🏆').catch(() => {});
      await message.channel.send(
        `🎉 Bravo ${message.author} ! Le nombre mystère était **${game.number}**.\n` +
          `Tu gagnes : **${game.reward}** !`
      );
    } else if (guess < game.number) {
      await message.react('🔼').catch(() => {}); // c'est plus
    } else {
      await message.react('🔽').catch(() => {}); // c'est moins
    }
    return;
  }

  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = args.shift().toLowerCase();

  if (TICKET_ONLY && !message.channel.name?.startsWith(TICKET_PREFIX)) return;

  // ---------- !price / !prix ----------
  if (command === 'price' || command === 'prix') {
    const embed = new EmbedBuilder()
      .setTitle('💰 𝗗𝗫𝗧 • 𝗣𝗥𝗜𝗖𝗘 𝗟𝗜𝗦𝗧')
      .setColor(0x111111)
      .setDescription(
        '## 🛒 Our products\n\n' +
          prices.map((p) => `### ▸ ${p.name}\n> **${p.price}**`).join('\n\n') +
          '\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
          '## 💸 Payment Methods\n\n' +
          `${PAYPAL_EMOJI} **PayPal** ➜ \`${PAYPAL_EMAIL}\`\n\n` +
          `${INTERAC_EMOJI} **Interac** ➜ \`${INTERAC_EMAIL}\`\n\n` +
          '━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
          '📩 A staff member will reply to you in this ticket.'
      )
      .setImage(GIF_URL)
      .setFooter({ text: 'DXT • Thanks for your trust!' });

    await message.reply({ embeds: [embed] });
  }

  // ---------- !vouch / !avis ----------
  if (command === 'vouch' || command === 'avis') {
    const note = parseInt(args[0], 10);
    const text = args.slice(1).join(' ');

    if (!note || note < 1 || note > 5 || !text) {
      return message.reply(
        '❌ Utilisation : `!vouch <note de 1 à 5> <ton avis>`\nExemple : `!vouch 5 Super service !`'
      );
    }

    const vouchChannel = await findVouchChannel(message.guild).catch(() => null);
    if (!vouchChannel) {
      return message.reply('❌ Salon vouch introuvable, préviens un admin.');
    }

    const number = await getNextVouchNumber(vouchChannel);
    const stars = '★'.repeat(note) + '☆'.repeat(5 - note);

    const embed = new EmbedBuilder()
      .setTitle(`Avis nº${number}`)
      .setColor(0x5865f2)
      .setThumbnail(message.author.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: 'Client', value: `${message.author}`, inline: true },
        { name: 'Note', value: `${stars} (${note}/5)`, inline: true },
        { name: 'Avis', value: `> ${text.slice(0, 1000)}` }
      )
      .setTimestamp();

    try {
      await vouchChannel.send({ embeds: [embed] });
    } catch (err) {
      console.error(err);
      return message.reply("❌ Impossible d'envoyer l'avis, préviens un admin.");
    }

    await message.reply(`✅ Merci pour ton avis ! Il a été posté dans ${vouchChannel}.`);
  }
});

client.login(TOKEN);

// Mini serveur pour que Render détecte un port ouvert
require('http')
  .createServer((req, res) => res.end('DXT Bot en ligne'))
  .listen(process.env.PORT || 10000);
