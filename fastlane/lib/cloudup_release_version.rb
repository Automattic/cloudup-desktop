# frozen_string_literal: true

# Release versions are `X.Y.Z`, with `X.Y.Z-betaN` for betas.
module CloudupReleaseVersion
  VERSION_PATTERN = /\A\d+\.\d+\.\d+\z/
  BETA_SUFFIX = /-beta(\d+)\z/

  module_function

  def valid_release_version?(version)
    VERSION_PATTERN.match?(version.to_s)
  end

  def prerelease?(version)
    BETA_SUFFIX.match?(version.to_s)
  end

  def base_version(version)
    version.sub(BETA_SUFFIX, '')
  end

  # The beta to cut for `release_version`, given the version the release branch is at.
  # The first beta follows any non-beta version, because the branch still has the version it was cut with.
  def next_beta_version(current_version:, release_version:)
    match = BETA_SUFFIX.match(current_version)
    return "#{release_version}-beta1" if match.nil?

    unless base_version(current_version) == release_version
      raise ArgumentError, "The release branch is at #{current_version}, which is not a beta of #{release_version}"
    end

    "#{release_version}-beta#{match[1].to_i + 1}"
  end

  def apps_cdn_build_type(version)
    prerelease?(version) ? 'Beta' : 'Production'
  end
end
