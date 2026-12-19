  // ---------- !inviter @personne1 @personne2 ... (admin seulement) ----------
  if (command === 'inviter') {
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return message.reply("❌ Tu n'as pas la permission d'utiliser cette commande.");
    }

    // Récupère les mentions ET les ID écrits à la main
    const ids = new Set(message.mentions.users.keys());
    for (const a of args) {
      const id = a.replace(/[<@!>]/g, '');
      if (/^\d{17,20}$/.test(id)) ids.add(id);
    }

    if (ids.size === 0) {
      return message.reply('❌ Utilisation : `!inviter @personne1 @personne2 ...`');
    }
    if (ids.size > 10) {
      return message.reply('❌ Maximum 10 personnes à la fois.');
    }

    const inviteChannel = await findInviteChannel(message.guild);
    if (!inviteChannel) {
      return message.reply("❌ Je n'ai la permission de créer une invitation dans aucun salon.");
    }

    const ok = [];
    const failed = [];

    for (const id of ids) {
      try {
        const user = await client.users.fetch(id);
        if (user.bot) {
          failed.push(`${user.username} (c'est un bot)`);
          continue;
        }
        // Un lien unique par personne : 24h, 1 utilisation
        const invite = await inviteChannel.createInvite({
          maxAge: 86400,
          maxUses: 1,
          unique: true,
          reason: `Invitation pour ${user.tag} par ${message.author.tag}`,
        });
        await user.send(`Voici ton invitation pour rejoindre **${message.guild.name}** : ${invite.url}`);
        ok.push(user.username);
      } catch (err) {
        failed.push(id);
      }
      await new Promise((r) => setTimeout(r, 2000)); // pause pour éviter les limites de Discord
    }

    let reply = '';
    if (ok.length) reply += `✅ Invitation envoyée à : ${ok.join(', ')}\n`;
    if (failed.length) reply += `❌ Échec (DM fermés ou ID invalide) : ${failed.join(', ')}`;
    return message.reply(reply);
  }
