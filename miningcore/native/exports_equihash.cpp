// Equihash-only exports (same entry points as upstream exports.cpp)
#include <vector>
#include "equi/equihashverify.h"
#define MODULE_API __attribute__((visibility("default")))

extern "C" MODULE_API bool equihash_verify_200_9_export(const char* header, int header_length, const char* solution, int solution_length, const char *personalization)
{
    if (header_length != 140) return false;
    const std::vector<unsigned char> vecSolution(solution, solution + solution_length);
    return verifyEH_200_9(header, vecSolution, personalization);
}

extern "C" MODULE_API bool equihash_verify_144_5_export(const char* header, int header_length, const char* solution, int solution_length, const char *personalization)
{
    if (header_length != 140) return false;
    const std::vector<unsigned char> vecSolution(solution, solution + solution_length);
    return verifyEH_144_5(header, vecSolution, personalization);
}

extern "C" MODULE_API bool equihash_verify_96_5_export(const char* header, int header_length, const char* solution, int solution_length, const char *personalization)
{
    if (header_length != 140) return false;
    const std::vector<unsigned char> vecSolution(solution, solution + solution_length);
    return verifyEH_96_5(header, vecSolution, personalization);
}
