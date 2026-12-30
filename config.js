// Les réglages du jeu que tu peux changer sans toucher au reste du code.
export const config = {
  nomDuJeu: 'La Coinche',

  jetonsDeDepart: 1000,

  // Mises proposées à la création d'une table. Garde des nombres pairs :
  // à 3 humains, deux gagnants peuvent avoir à se partager 3 mises.
  misesProposees: [0, 50, 100, 200, 500, 1000],

  // Une case de la roue par nombre, toutes ont la même chance de sortir.
  // Répète un nombre pour qu'il tombe plus souvent.
  roue: [50, 200, 100, 500, 50, 300, 100, 1000, 150, 250],

  // La roue se recharge à minuit dans ce fuseau horaire.
  fuseauHoraire: 'Europe/Paris',

  // Rythme de la partie, en millisecondes.
  delaiRobot: 900,
  delaiFinDePli: 1500,
  delaiAbsent: 30_000, // un joueur déconnecté est remplacé par un robot après ce délai
  delaiAbandon: 10 * 60_000, // plus aucun humain connecté : partie annulée, mises rendues
};
