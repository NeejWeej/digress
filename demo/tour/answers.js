// Used both when you ask in a blank demo chat and in the downloadable conversation.
export const overview = `## The color of air

Sunlight looks white because many colors reach us together. Along the way, air molecules scatter some of that light in new directions. Blue light scatters more easily than red light.

## Where blue light goes

Look at a patch of sky far from the Sun. You see light that started out heading somewhere else. Some of it changed direction and reached you. That scattered light gives the sky its blue color.

## The long way through

Near sunset, sunlight takes a longer path through the atmosphere. More of the blue light leaves the direct beam, so the light reaching you from the horizon looks warmer.

## A different kind of white

Cloud droplets are much larger than air molecules. They scatter the visible colors more evenly. Mix those colors together again and you get white.

## After the Sun sets

The ground can be in shadow while the high air still catches sunlight. That’s why twilight lasts after the Sun has slipped below the horizon.`;

// This is source text for the app's normal QuickJS widget renderer. It never runs in the tour page.
const diagram = `\`\`\`widget
function init() { return { low: 0 }; }
function step(s) { if (s.low === 100) return false; s.low = Math.min(100, s.low + 10); }
function update(s, e) { if (e.type === 'input') s.low = Number(e.value); }
function view(s) {
  var a = s.low / 100, x = 155 + a * 195, y = 42 + a * a * 83;
  function hue(c, d) { return 'rgb(' + c.map(function(n, i){return Math.round(n*(1-a) + d[i]*a)}).join(',') + ')'; }
  var top = hue([62,139,207],[132,74,120]), horizon = hue([197,233,247],[255,151,70]);
  var sun = hue([255,254,224],[255,228,157]);
  return '<svg viewBox="0 0 460 174" aria-label="The sun above a mountain ridge">' +
    '<defs><linearGradient id="haze" x2="0" y2="1"><stop stop-color="'+top+'"/><stop offset="1" stop-color="'+horizon+'"/></linearGradient></defs>' +
    '<rect width="460" height="174" rx="7" fill="url(#haze)"/>' +
    '<circle cx="'+x+'" cy="'+y+'" r="40" fill="'+sun+'" opacity=".16"/><circle cx="'+x+'" cy="'+y+'" r="24" fill="'+sun+'"/>' +
    '<path fill="'+hue([91,138,161],[159,87,85])+'" d="M0 108L50 86 110 120 170 96 300 145 401 111 460 129V174H0Z"/>' +
    '<path fill="'+hue([32,82,99],[72,48,74])+'" d="M0 100L85 138 127 120 229 160 318 150 358 155 460 120V174H0Z"/></svg>' +
    '<label class="w-row">Noon <input aria-label="Sun position" type="range" data-input="low" min="0" max="100" value="'+s.low+'"> Sunset</label>' +
    '<div class="w-note">' + (a < .4 ? 'Short path · More blue stays in the beam.' : a < .8 ? 'Longer path · More blue scatters away.' : 'Low sun · The direct light looks warmer.') + '</div>';
}
\`\`\``;

export const sunset = 'When the Sun is low, its light travels through more air. Much of the blue scatters away before it reaches you. More of the red makes it through.\n\n' +
  'Move the sun toward the horizon to see the change.\n\n' + diagram;
