# frozen_string_literal: true

require 'minitest/autorun'
require_relative '../lib/cloudup_release_version'

class CloudupReleaseVersionTest < Minitest::Test
  def test_release_versions_are_plain_semver
    assert CloudupReleaseVersion.valid_release_version?('1.2.3')
    refute CloudupReleaseVersion.valid_release_version?('1.2.3-beta1')
    refute CloudupReleaseVersion.valid_release_version?('v1.2.3')
    refute CloudupReleaseVersion.valid_release_version?('1.2')
    refute CloudupReleaseVersion.valid_release_version?(nil)
  end

  def test_first_beta_follows_the_version_the_branch_was_cut_with
    assert_equal '1.3.0-beta1', CloudupReleaseVersion.next_beta_version(current_version: '1.2.5', release_version: '1.3.0')
  end

  def test_later_betas_increment
    assert_equal '1.3.0-beta2', CloudupReleaseVersion.next_beta_version(current_version: '1.3.0-beta1', release_version: '1.3.0')
    assert_equal '1.3.0-beta10', CloudupReleaseVersion.next_beta_version(current_version: '1.3.0-beta9', release_version: '1.3.0')
  end

  def test_beta_of_another_release_is_rejected
    assert_raises(ArgumentError) do
      CloudupReleaseVersion.next_beta_version(current_version: '1.2.0-beta3', release_version: '1.3.0')
    end
  end

  def test_betas_and_production_builds_get_their_build_type
    assert_equal 'Beta', CloudupReleaseVersion.apps_cdn_build_type('1.3.0-beta2')
    assert_equal 'Production', CloudupReleaseVersion.apps_cdn_build_type('1.3.0')
  end
end
