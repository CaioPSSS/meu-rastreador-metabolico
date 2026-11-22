import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Metabolic Tracker — Controle Metabólico Adaptativo',
    short_name: 'Metabolic',
    description:
      'Rastreamento adaptativo de peso, calorias, macros e composição corporal com motor híbrido determinístico + IA.',
    start_url: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#080d1a',
    theme_color: '#080d1a',
    lang: 'pt-BR',
    categories: ['health', 'fitness', 'lifestyle'],
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'maskable',
      },
    ],
  };
}
