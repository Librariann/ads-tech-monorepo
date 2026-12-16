import type { SearchAdInput } from './search-ad-input';

export function pausedSearchAdOperations(
  campaign: string,
  group: string,
  searchAd: SearchAdInput,
) {
  return [
    {
      adGroupOperation: {
        create: {
          resourceName: group,
          name: searchAd.adGroupName,
          campaign,
          type: 'SEARCH_STANDARD',
          status: 'PAUSED',
          cpcBidMicros: searchAd.cpcBidMicros,
        },
      },
    },
    ...searchAd.keywords.map((text) => ({
      adGroupCriterionOperation: {
        create: {
          adGroup: group,
          status: 'PAUSED',
          keyword: { text, matchType: searchAd.keywordMatchType },
        },
      },
    })),
    {
      adGroupAdOperation: {
        create: {
          adGroup: group,
          status: 'PAUSED',
          ad: {
            finalUrls: [searchAd.finalUrl],
            responsiveSearchAd: {
              headlines: searchAd.headlines.map((text) => ({ text })),
              descriptions: searchAd.descriptions.map((text) => ({ text })),
            },
          },
        },
      },
    },
  ];
}
