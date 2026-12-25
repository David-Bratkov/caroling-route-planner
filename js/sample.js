// Demo route: 10 public landmarks around downtown Vancouver, Washington.
// Real, public places only (no private homes), so a shared demo is safe to show.

export const SAMPLE_ROUTE = {
  name: 'Demo: Downtown Vancouver WA',
  start: { label: 'Esther Short Park, W 8th St & Columbia St, Vancouver, WA', lat: 45.6261, lng: -122.6743 },
  endMode: 'round',
  end: null,
  minutesPerHouse: 5,
  provider: 'osrm',
  stops: [
    { publicName: 'City Hall', label: 'Vancouver City Hall, 415 W 6th St, Vancouver, WA', lat: 45.6253, lng: -122.6758 },
    { publicName: 'Library', label: 'Vancouver Community Library, 901 C St, Vancouver, WA', lat: 45.6309, lng: -122.6717 },
    { publicName: 'Officers Row', label: 'Marshall House, Officers Row, Vancouver, WA', lat: 45.6292, lng: -122.6633 },
    { publicName: 'Fort Vancouver', label: 'Fort Vancouver Visitor Center, 1501 E Evergreen Blvd, Vancouver, WA', lat: 45.6284, lng: -122.6563 },
    { publicName: 'Pearson Air Museum', label: 'Pearson Air Museum, 1115 E 5th St, Vancouver, WA', lat: 45.6221, lng: -122.6570 },
    { publicName: 'Waterfront Park', label: 'Vancouver Waterfront Park, 695 Waterfront Way, Vancouver, WA', lat: 45.6203, lng: -122.6762 },
    { publicName: 'Clark College', label: 'Clark College, 1933 Fort Vancouver Way, Vancouver, WA', lat: 45.6355, lng: -122.6510 },
    { publicName: 'Marshall Center', label: 'Marshall Community Center, 1009 E McLoughlin Blvd, Vancouver, WA', lat: 45.6384, lng: -122.6603 },
    { publicName: 'Leverich Park', label: 'Leverich Park, 4000 NE 39th St, Vancouver, WA', lat: 45.6582, lng: -122.6492 },
    { publicName: 'Water Center', label: 'Water Resources Education Center, 4600 SE Columbia Way, Vancouver, WA', lat: 45.6008, lng: -122.6114 },
  ],
};
